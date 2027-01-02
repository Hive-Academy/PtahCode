import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AISessionConfig } from '@ptah-extension/shared';
import type {
  ProcessHost,
  ProcessRow,
} from './helpers/session-lifecycle/process-ownership';
import { decideRemoteEdit } from './permission/prompt-settlement';
import {
  createEditFence,
  createRemoteAdmission,
  readRemoteQuery,
  withRemoteQuery,
} from './remote-admission';
import {
  IdSchema,
  type Admission,
  type Card,
  type EngineItem,
  type Live,
  type Mode,
  type Picked,
  type RemoteAdmissionWiring,
  type RemoteQueryBinding,
} from './remote-admission.types';
import type {
  HookEvent,
  HookInput,
  HookJSONOutput,
  SDKMessage,
  SpawnOptions,
} from './types/sdk-types/claude-sdk.types';

const id = (value: string) => IdSchema.parse(value);
const SESSION = '11111111-1111-4111-8111-111111111111';
const picked: Picked = {
  mode: 'auto-edit',
  model: 'model',
  effort: 'max',
  catalogRevision: 3,
};
const input = (settings: Picked | null = picked): Admission => ({
  ref: { workspaceId: id('ws'), workId: id('work'), generation: 2 },
  containerName: 'ptah-work-work-g2-abc.scope',
  tabId: id('tab'),
  sessionId: null,
  wait: { questionMs: null, hookMs: 1000 },
  profile: 2,
  settings,
});
const flush = async (turns = 30) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};
const message = (value: object) =>
  ({ session_id: SESSION, ...value }) as unknown as SDKMessage;
const state = (value: 'idle' | 'running') =>
  message({ type: 'system', subtype: 'session_state_changed', state: value });
/** The CLI reports its own mode, for example after the agent entered plan mode. */
const cliMode = (permissionMode: string) =>
  message({ type: 'system', subtype: 'status', status: null, permissionMode });
const result = () => message({ type: 'result', subtype: 'success' });
const tasks = (...ids: string[]) =>
  message({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: ids.map((task_id) => ({ task_id, task_type: 'local_agent' })),
  });

function setup(over: Partial<RemoteAdmissionWiring> = {}) {
  const trace: string[] = [];
  const items: EngineItem[] = [];
  const errors: unknown[] = [];
  const table = new Map<number, ProcessRow>();
  let failSync = false;
  let survive = false;
  let applied: unknown = { applied: { effort: 'max' } };
  let binding: RemoteQueryBinding | undefined;
  const setter = jest.fn(async (mode: Mode) => {
    trace.push(`setter:${mode}`);
  });
  const settled: string[] = [];
  const query = {
    interrupt: async () => {
      trace.push('interrupt');
    },
    getSettings: jest.fn(async () => applied),
  };
  const host: ProcessHost = {
    processes: async () => [...table.values()],
    signal: (pid) => {
      if (!survive) table.delete(pid);
    },
    wait: async () => undefined,
    scopes: null,
  };
  const launch = {} as SpawnOptions;
  const spawner = {
    spawn: jest.fn(() => {
      table.set(10, { pid: 10, parentPid: 1, startedAt: 100 });
      return {
        pid: 10,
        exitObserved: false,
        windowsJob: 'none',
        kill: () => true,
      } as never;
    }),
  };
  const cancel = jest.fn(async () => {
    trace.push('cancel');
  });
  const send = jest.fn(async (_text: string) => undefined);
  const session = {
    send,
    setMode: (mode: Mode) =>
      required(binding).changeLevel(
        mode,
        () => setter(mode),
        (outcome) => settled.push(`${mode}:${outcome}`),
      ),
    abort: jest.fn(() => {
      trace.push('abort');
    }),
  };
  const wiring: RemoteAdmissionWiring = {
    open: async (_input, _settings, bound) => {
      binding = bound;
      bound.spawn(launch);
      bound.attachQuery(query);
      return session;
    },
    defaults: async () => ({ ...picked, mode: 'ask' }),
    prompts: () => ({
      answer: async () => ({}) as Card,
      setQuestionWait: async () => undefined,
      cancel,
    }),
    decideEdit: jest.fn(async (mode: Mode): Promise<HookJSONOutput> => ({
      systemMessage: mode,
    })),
    spawner,
    onError: (error) => errors.push(error),
    host,
    ...over,
  };
  const engine = createRemoteAdmission(wiring);
  const emit = async (item: EngineItem) => {
    if ('kind' in item && item.kind === 'processes') {
      trace.push('record');
      if (failSync) throw new Error('disk full');
    }
    items.push(item);
  };
  const kinds = () =>
    items.map((item) => ('kind' in item ? item.kind : 'live'));
  const hook = (event: HookEvent, value: object, signal?: AbortSignal) => {
    const matcher = required(binding).hooks[event]?.[0];
    return required(matcher).hooks[0](
      { hook_event_name: event, session_id: SESSION, ...value } as HookInput,
      undefined,
      { signal: signal ?? new AbortController().signal },
    );
  };
  return {
    engine,
    emit,
    items,
    kinds,
    errors,
    trace,
    table,
    setter,
    settled,
    query,
    session,
    spawner,
    cancel,
    wiring,
    hook,
    launch,
    bound: () => required(binding),
    fail: (value: boolean) => (failSync = value),
    survive: () => (survive = true),
    apply: (effort: unknown) => (applied = { applied: { effort } }),
    settings: (value: unknown) => (applied = value),
  };
}
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Not wired');
  return value;
}
/** The record of a revision, which ends only when the test says so. */
function stalled() {
  let resolve = (): void => undefined;
  let reject = (_error: Error): void => undefined;
  const done = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { confirm: jest.fn((_live: Live) => done), resolve, reject };
}
async function running(h = setup()) {
  const handle = h.engine.prepare(input(), h.emit);
  await handle.ready;
  await handle.submit('hello');
  h.bound().observe(state('running'));
  return { ...h, handle };
}

describe('createRemoteAdmission', () => {
  it.each([
    'open',
    'defaults',
    'prompts',
    'decideEdit',
    'spawner',
    'onError',
  ] as const)('refuses a wiring without %s', (name) => {
    const { wiring } = setup();
    expect(() =>
      createRemoteAdmission({ ...wiring, [name]: undefined } as never),
    ).toThrow(name);
  });

  it('owns the process before it is ready and sends no input before', async () => {
    const h = setup();
    const handle = h.engine.prepare(input(), h.emit);
    expect(h.items).toEqual([]);
    expect(await handle.ready).toEqual({
      generation: 2,
      revision: 1,
      confirmed: picked,
      planning: false,
      changedBy: null,
    });
    expect(handle.spawnAttempted).toBe(true);
    expect(h.kinds()).toEqual(['ownership', 'processes']);
    expect(h.session.send).not.toHaveBeenCalled();
    await handle.submit('hello');
    expect(h.session.send).toHaveBeenCalledWith('hello');
    await expect(handle.submit('again')).rejects.toThrow('already has');
    expect(() => h.engine.prepare(input(), h.emit)).toThrow('already has');
  });

  it('uses the worker defaults when the admission names no settings', async () => {
    const h = setup();
    const live = await h.engine.prepare(input(null), h.emit).ready;
    expect(live.confirmed.mode).toBe('ask');
  });

  it.each([
    ['a lower tier', { applied: { effort: 'high' } }],
    ['no tier', { applied: { effort: null } }],
    ['an unknown tier', { applied: { effort: 'ultra' } }],
    ['no evidence', {}],
    ['no response', undefined],
  ])('refuses %s before input', async (_name, value) => {
    const h = setup();
    h.settings(value);
    const handle = h.engine.prepare(input(), h.emit);
    await expect(handle.ready).rejects.toThrow(/effort/i);
    await expect(handle.submit('hello')).rejects.toThrow(/effort/i);
    expect(h.session.send).not.toHaveBeenCalled();
    expect(await handle.stop()).toBe('ended');
  });

  it('checks the tier again right before the input', async () => {
    const h = setup();
    const handle = h.engine.prepare(input(), h.emit);
    await handle.ready;
    h.apply('high');
    await expect(handle.submit('hello')).rejects.toThrow('high applies');
    expect(h.session.send).not.toHaveBeenCalled();
  });

  it('refuses an SDK without the settings probe', async () => {
    const h = setup();
    Object.assign(h.query, { getSettings: undefined });
    await expect(h.engine.prepare(input(), h.emit).ready).rejects.toThrow(
      'cannot report',
    );
  });
});

describe('permission changes', () => {
  it('commits after the acknowledgment and keeps the old mode on rejection', async () => {
    const h = await running();
    const live = await h.handle.change('ask', id('op'));
    expect(live).toMatchObject({
      revision: 2,
      confirmed: { mode: 'ask' },
      changedBy: { mine: false },
    });
    h.setter.mockRejectedValueOnce(new Error('sdk refused'));
    await expect(h.handle.change('yolo', id('op2'))).rejects.toThrow(
      'sdk refused',
    );
    expect(h.settled).toEqual(['ask:acknowledged', 'yolo:refused']);
    expect(
      await h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'e' }),
    ).toEqual({ systemMessage: 'ask' });
  });

  it.each(['Edit', 'Write', 'NotebookEdit'])(
    'holds %s during a change and drains a released one first',
    async (tool) => {
      const h = await running();
      expect(h.bound().hooks.PreToolUse?.[0].matcher?.split('|')).toContain(
        tool,
      );
      await h.hook('PreToolUse', { tool_name: tool, tool_use_id: 'a' });
      const change = h.handle.change('ask', id('op'));
      await flush();
      expect(h.setter).not.toHaveBeenCalled();
      const held = h.hook('PreToolUse', {
        tool_name: tool,
        tool_use_id: 'b',
        agent_id: 'subagent',
      });
      await flush();
      expect(h.wiring.decideEdit).toHaveBeenCalledTimes(1);
      h.bound().permissionReached('a');
      await change;
      expect(await held).toEqual({ systemMessage: 'ask' });
    },
  );

  it.each(['PostToolUse', 'PostToolUseFailure'] as const)(
    'drains on %s and records the processes',
    async (event) => {
      const h = await running();
      await h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'a' });
      const change = h.handle.change('ask', id('op'));
      const before = h.kinds().filter((kind) => kind === 'processes').length;
      await h.hook(event, { tool_name: 'Edit', tool_use_id: 'a' });
      await change;
      expect(h.kinds().filter((kind) => kind === 'processes')).toHaveLength(
        before + 1,
      );
    },
  );

  it('drains an edit that another rule denied through its tool result', async () => {
    const h = await running();
    await h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'a' });
    const change = h.handle.change('ask', id('op'));
    h.bound().observe(
      message({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a' }] },
      }),
    );
    await expect(change).resolves.toMatchObject({ revision: 2 });
  });

  it('gives every edit decision the plan files of the same CLI session', async () => {
    const decideEdit = jest.fn(
      async (
        _mode: Mode,
        _input: unknown,
        _plans: unknown,
      ): Promise<HookJSONOutput> => ({}),
    );
    const h = await running(setup({ decideEdit }));
    for (const tool_use_id of ['a', 'b'])
      await h.hook('PreToolUse', { tool_name: 'Write', tool_use_id });
    const [first, second] = decideEdit.mock.calls.map((call) => call[2]);
    expect(first).toBe(second);
    expect(first).toBeDefined();
    // A later work item of the same CLI session sees the same record.
    const next = h.engine.prepare(
      {
        ...input(),
        ref: { ...input().ref, workId: id('next-work') },
        tabId: id('next-tab'),
      },
      h.emit,
    );
    await next.ready;
    await h.hook('PreToolUse', { tool_name: 'Write', tool_use_id: 'n' });
    expect(decideEdit.mock.calls[2][2]).toBe(first);
    // Another session of the same worker has its own record.
    await h.hook('PreToolUse', {
      tool_name: 'Write',
      tool_use_id: 'c',
      session_id: 'another-session',
    });
    expect(decideEdit.mock.calls[3][2]).not.toBe(first);
  });

  describe('the plan file of a CLI session', () => {
    let configDir: string;
    let plans: string;
    let file: string;
    let calls = 0;
    beforeEach(() => {
      configDir = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-claims-')));
      plans = join(configDir, 'plans');
      mkdirSync(plans);
      file = join(plans, 'calm-fox.md');
    });
    afterEach(() => rmSync(configDir, { recursive: true, force: true }));

    async function inPlan() {
      const h = await running(setup({ decideEdit: decideRemoteEdit }));
      await h.handle.change('plan', id('plan'));
      /** One edit of a session, in the steps of the CLI. */
      const edit = (session_id: string, over: object = {}) => {
        const call = {
          session_id,
          transcript_path: join(configDir, 'projects', '-app', 's.jsonl'),
          tool_name: 'Write',
          tool_input: { file_path: file },
          tool_use_id: `plan-${++calls}`,
          ...over,
        };
        return {
          ask: async () => {
            const output = await h.hook('PreToolUse', call);
            if (Object.keys(output).length === 0) return 'cli';
            expect(output).toMatchObject({
              hookSpecificOutput: { permissionDecision: 'ask' },
            });
            return 'asks';
          },
          done: (type: 'create' | 'update', response: object = {}) =>
            h.hook('PostToolUse', {
              ...call,
              tool_response: { type, filePath: file, ...response },
            }),
          failed: () =>
            h.hook('PostToolUseFailure', { ...call, error: 'failed' }),
        };
      };
      /** A whole first write, which ends with the plan file on the disk. */
      const create = async (session: string) => {
        const write = edit(session);
        expect(await write.ask()).toBe('cli');
        writeFileSync(file, `plan of ${session}`);
        await write.done('create');
      };
      return { h, edit, create };
    }

    it('asks when the file appeared after an edit that did not run', async () => {
      const { edit } = await inPlan();
      expect(await edit('A').ask()).toBe('cli');
      writeFileSync(file, 'plan of B');
      expect(await edit('A').ask()).toBe('asks');
      expect(await edit('C').ask()).toBe('asks');
    });

    it('asks when the first write failed', async () => {
      const { edit, create } = await inPlan();
      const first = edit('A');
      expect(await first.ask()).toBe('cli');
      await first.failed();
      // The failed write holds the name no longer.
      await create('B');
      expect(await edit('A').ask()).toBe('asks');
      expect(await edit('B').ask()).toBe('cli');
    });

    it.each<[string, 'create' | 'update', object]>([
      ['replaced an existing file', 'update', {}],
      ['was only staged', 'create', { staged: true }],
    ])('asks after a write that %s', async (_name, type, response) => {
      const { edit } = await inPlan();
      const write = edit('A');
      expect(await write.ask()).toBe('cli');
      writeFileSync(file, 'plan of B');
      await write.done(type, response);
      expect(await edit('A').ask()).toBe('asks');
    });

    it('takes no result of another call or session as proof', async () => {
      const { edit } = await inPlan();
      expect(await edit('A', { tool_use_id: 'x' }).ask()).toBe('cli');
      writeFileSync(file, 'plan');
      await edit('A').done('create');
      await edit('B', { tool_use_id: 'x' }).done('create');
      expect(await edit('A').ask()).toBe('asks');
      expect(await edit('B').ask()).toBe('asks');
    });

    it('lets one of two sessions create the same new file', async () => {
      const { edit } = await inPlan();
      const first = edit('A');
      const [a, b] = await Promise.all([first.ask(), edit('B').ask()]);
      expect([a, b].sort()).toEqual(['asks', 'cli']);
    });

    it('holds a new name for one session, in any letter case', async () => {
      const { edit } = await inPlan();
      expect(await edit('A').ask()).toBe('cli');
      const file_path = join(plans, 'Calm-Fox.md');
      expect(await edit('B', { tool_input: { file_path } }).ask()).toBe('asks');
      // The same session can try again.
      expect(await edit('A').ask()).toBe('cli');
    });

    it('asks for a file that replaced the own one', async () => {
      const { edit, create } = await inPlan();
      await create('A');
      expect(await edit('A').ask()).toBe('cli');
      const other = join(configDir, 'other.md');
      writeFileSync(other, 'plan of B');
      renameSync(other, file);
      expect(await edit('A').ask()).toBe('asks');
    });

    it('asks for a link that replaced the own file', async () => {
      const { edit, create } = await inPlan();
      await create('A');
      const other = join(configDir, 'other.md');
      renameSync(file, other);
      symlinkSync(other, file);
      expect(await edit('A').ask()).toBe('asks');
    });

    it.each(['plan', 'auto-edit', 'ask'] as const)(
      'keeps the own file after an edit under %s that replaced it on the disk',
      async (mode) => {
        const { h, edit, create } = await inPlan();
        await create('A');
        await h.handle.change(mode, id('other'));
        const next = edit('A', { tool_name: 'Edit' });
        expect(await next.ask()).toBe(mode === 'ask' ? 'asks' : 'cli');
        const temporary = `${file}.tmp`;
        writeFileSync(temporary, 'new plan');
        renameSync(temporary, file);
        await next.done('update');
        await h.handle.change('plan', id('again'));
        expect(await edit('A').ask()).toBe('cli');
        expect(await edit('B').ask()).toBe('asks');
      },
    );

    it('takes no new file of another mode as a plan file', async () => {
      const { h, edit } = await inPlan();
      await h.handle.change('auto-edit', id('auto'));
      const write = edit('A');
      expect(await write.ask()).toBe('cli');
      writeFileSync(file, 'text');
      await write.done('create');
      await h.handle.change('plan', id('again'));
      expect(await edit('A').ask()).toBe('asks');
    });
  });

  it('denies an edit when its decision fails or is invalid', async () => {
    const decideEdit = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('nonsense');
    const h = await running(setup({ decideEdit }));
    for (const tool_use_id of ['a', 'b'])
      expect(
        await h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id }),
      ).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    // Neither edit blocks a later change.
    await h.handle.change('ask', id('op'));
  });

  it('holds an edit until the worker recorded the new revision', async () => {
    const h = await running();
    const record = stalled();
    const change = h.handle.change('yolo', id('op'), record.confirm);
    await flush();
    expect(h.setter).toHaveBeenCalledWith('yolo');
    expect(record.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 2,
        confirmed: expect.objectContaining({ mode: 'yolo' }),
      }),
    );
    let released = false;
    const held = h
      .hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'a' })
      .finally(() => (released = true));
    await flush();
    expect(released).toBe(false);
    expect(h.settled).toEqual([]);

    record.resolve();
    expect(await change).toMatchObject({ revision: 2 });
    expect(await held).toEqual({ systemMessage: 'yolo' });
    expect(h.settled).toEqual(['yolo:acknowledged']);
    // The worker recorded it with its author, so no item repeats it.
    expect(h.items.filter((item) => !('kind' in item))).toEqual([]);
  });

  it('denies edits after a failed record until a later change is recorded', async () => {
    const h = await running();
    const record = stalled();
    const change = h.handle.change('yolo', id('op'), record.confirm);
    await flush();
    const held = h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'a' });
    record.reject(new Error('disk full'));
    await expect(change).rejects.toThrow('disk full');
    const denied = { hookSpecificOutput: { permissionDecision: 'deny' } };
    expect(await held).toMatchObject(denied);
    expect(h.settled).toEqual([]);

    h.setter.mockRejectedValueOnce(new Error('sdk refused'));
    await expect(
      h.handle.change('ask', id('refused'), async () => undefined),
    ).rejects.toThrow('sdk refused');
    expect(
      await h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'b' }),
    ).toMatchObject(denied);

    // The failed record may still be on the disk, so its number is not reused.
    expect(
      await h.handle.change('ask', id('next'), async () => undefined),
    ).toMatchObject({ revision: 3, confirmed: { mode: 'ask' } });
    expect(
      await h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'c' }),
    ).toEqual({ systemMessage: 'ask' });
  });

  it('holds an edit until a change of the host was delivered', async () => {
    const h = setup();
    const record = stalled();
    const handle = h.engine.prepare(input(), (item) =>
      'kind' in item ? h.emit(item) : record.confirm(item),
    );
    await handle.ready;
    const change = h.session.setMode('yolo');
    await flush();
    const held = h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id: 'a' });
    await flush();
    expect(record.confirm).toHaveBeenCalledTimes(1);
    expect(h.wiring.decideEdit).not.toHaveBeenCalled();
    record.resolve();
    await change;
    expect(await held).toEqual({ systemMessage: 'yolo' });
  });

  it('records a change of the host apart from a change of the worker', async () => {
    const h = await running();
    const confirm = jest.fn(async (_live: Live) => undefined);
    const own = h.handle.change('yolo', id('op'), confirm);
    await flush(2);
    const other = h.session.setMode('plan');
    await Promise.all([own.catch(() => undefined), other]);
    await flush();
    expect(confirm.mock.calls.map(([live]) => live.confirmed.mode)).toEqual([
      'yolo',
    ]);
    expect(h.items.at(-1)).toMatchObject({
      revision: 3,
      confirmed: { mode: 'plan' },
      changedBy: null,
    });
  });

  it('publishes a change that did not come from the worker', async () => {
    const h = await running();
    await h.session.setMode('plan');
    await flush();
    expect(h.items.at(-1)).toMatchObject({
      revision: 2,
      confirmed: { mode: 'plan' },
      changedBy: null,
    });
  });

  const states = (items: readonly EngineItem[]) =>
    items.filter((item): item is Live => !('kind' in item));
  const edit = { tool_name: 'Edit', tool_use_id: 'after' };

  it('numbers a change after a plan state that the CLI reported', async () => {
    const h = await running();
    h.bound().observe(cliMode('plan'));
    await flush();
    expect(states(h.items)).toEqual([
      expect.objectContaining({ revision: 2, planning: true }),
    ]);
    const confirm = jest.fn(async (live: Live) => {
      // The check of the worker, whose client knows revision 2.
      if (live.revision <= 2) throw new Error('Unverified mode change');
    });
    await expect(
      h.handle.change('yolo', id('op'), confirm),
    ).resolves.toMatchObject({ revision: 3, planning: false });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await h.hook('PreToolUse', edit)).toEqual({ systemMessage: 'yolo' });

    h.bound().observe(cliMode('plan'));
    h.bound().observe(cliMode('default'));
    await flush();
    expect(states(h.items).map((live) => live.revision)).toEqual([2, 4, 5]);
  });

  it('keeps a plan state that came during the record of a change', async () => {
    const h = await running();
    const record = stalled();
    const change = h.handle.change('yolo', id('op'), record.confirm);
    await flush();
    h.bound().observe(cliMode('plan'));
    await flush();
    expect(states(h.items)).toEqual([]);
    record.resolve();
    const merged = {
      revision: 3,
      planning: true,
      confirmed: { ...picked, mode: 'yolo' },
    };
    expect(await change).toMatchObject(merged);
    await flush();
    expect(record.confirm.mock.calls.map(([live]) => live)).toEqual([
      expect.objectContaining({ revision: 2, planning: false }),
    ]);
    expect(states(h.items)).toEqual([expect.objectContaining(merged)]);
    expect(await h.hook('PreToolUse', edit)).toEqual({ systemMessage: 'yolo' });
  });

  it('applies that plan state to the earlier mode when the record fails', async () => {
    const h = await running();
    const record = stalled();
    const change = h.handle.change('yolo', id('op'), record.confirm);
    await flush();
    h.bound().observe(cliMode('plan'));
    record.reject(new Error('disk full'));
    await expect(change).rejects.toThrow('disk full');
    await flush();
    expect(states(h.items)).toEqual([
      expect.objectContaining({
        revision: 3,
        planning: true,
        confirmed: picked,
      }),
    ]);
  });
});

describe('a permission change without an answer in time', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** Sends a change whose setter answers only when the test says so. */
  async function late(
    h: Awaited<ReturnType<typeof running>>,
    mode: Mode,
    by: 'worker' | 'host' = 'worker',
    confirm?: (live: Live) => Promise<void>,
  ) {
    let answer = (_error?: Error): void => undefined;
    h.setter.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          answer = (error) => (error ? reject(error) : resolve());
        }),
    );
    let failure: unknown;
    const change =
      by === 'worker'
        ? h.handle.change(mode, id('op'), confirm)
        : h.session.setMode(mode);
    void Promise.resolve(change).catch((error: unknown) => (failure = error));
    await jest.advanceTimersByTimeAsync(9_999);
    expect(failure).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(failure).toEqual(
      expect.objectContaining({
        message: 'The permission change did not finish in time',
      }),
    );
    return async (error?: Error) => {
      answer(error);
      await flush();
    };
  }
  const edit = (h: ReturnType<typeof setup>, tool_use_id: string) =>
    h.hook('PreToolUse', { tool_name: 'Edit', tool_use_id });
  const denied = { hookSpecificOutput: { permissionDecision: 'deny' } };
  const lives = (h: ReturnType<typeof setup>) =>
    h.items.filter((item) => !('kind' in item));

  it.each([
    ['worker', { mine: false }],
    ['host', null],
  ] as const)(
    'publishes the mode when the answer of a %s change comes late',
    async (by, changedBy) => {
      const h = await running();
      const answer = await late(h, 'yolo', by);
      expect(h.settled).toEqual([]);
      expect(lives(h)).toEqual([]);
      expect(await edit(h, 'a')).toMatchObject(denied);

      await answer();
      expect(h.settled).toEqual(['yolo:acknowledged']);
      expect(lives(h)).toEqual([
        expect.objectContaining({
          revision: 2,
          confirmed: expect.objectContaining({ mode: 'yolo' }),
          changedBy: changedBy && expect.objectContaining(changedBy),
        }),
      ]);
      expect(await edit(h, 'b')).toEqual({ systemMessage: 'yolo' });
      h.bound().permissionReached('b');
      expect(await h.handle.change('ask', id('next'))).toMatchObject({
        revision: 3,
      });
    },
  );

  it('relaxes after a late answer only when the worker recorded it', async () => {
    const h = await running();
    const record = stalled();
    const answer = await late(h, 'yolo', 'worker', record.confirm);
    expect(record.confirm).not.toHaveBeenCalled();
    await answer();
    expect(record.confirm).toHaveBeenCalledTimes(1);
    expect(h.settled).toEqual([]);
    expect(await edit(h, 'a')).toMatchObject(denied);
    record.resolve();
    await flush();
    expect(h.settled).toEqual(['yolo:acknowledged']);
    expect(await edit(h, 'b')).toEqual({ systemMessage: 'yolo' });
    expect(lives(h)).toEqual([]);
  });

  it('keeps edits denied and reports it when the late record fails', async () => {
    const h = await running();
    const record = stalled();
    const answer = await late(h, 'yolo', 'worker', record.confirm);
    await answer();
    const failure = new Error('disk full');
    record.reject(failure);
    await flush();
    expect(h.settled).toEqual([]);
    expect(h.errors).toEqual([failure]);
    expect(await edit(h, 'a')).toMatchObject(denied);
  });

  it('rejects a change whose record does not end, and relaxes when it does', async () => {
    const h = await running();
    const record = stalled();
    const change = h.handle.change('yolo', id('op'), record.confirm);
    const rejected = expect(change).rejects.toThrow('record did not finish');
    await jest.advanceTimersByTimeAsync(10_000);
    await rejected;
    expect(await edit(h, 'a')).toMatchObject(denied);
    record.resolve();
    await flush();
    expect(h.settled).toEqual(['yolo:acknowledged']);
    expect(await edit(h, 'b')).toEqual({ systemMessage: 'yolo' });
  });

  it('ignores the late answer after a newer change was confirmed', async () => {
    const h = await running();
    const answer = await late(h, 'yolo');
    await h.handle.change('ask', id('next'));
    await answer();
    expect(h.settled).toEqual(['ask:acknowledged']);
    expect(lives(h)).toEqual([
      expect.objectContaining({
        confirmed: expect.objectContaining({ mode: 'ask' }),
      }),
    ]);
    expect(await edit(h, 'a')).toEqual({ systemMessage: 'ask' });
  });

  it('ignores the late answer after a newer change got no answer', async () => {
    const h = await running();
    const first = await late(h, 'yolo');
    const second = await late(h, 'ask');
    await first();
    expect(h.settled).toEqual([]);
    expect(await edit(h, 'a')).toMatchObject(denied);
    await second();
    expect(h.settled).toEqual(['ask:acknowledged']);
    expect(lives(h)).toHaveLength(1);
  });

  it('publishes the late answer after a newer change was refused', async () => {
    const h = await running();
    const answer = await late(h, 'yolo');
    h.setter.mockRejectedValueOnce(new Error('sdk refused'));
    await expect(h.handle.change('ask', id('next'))).rejects.toThrow(
      'sdk refused',
    );
    expect(await edit(h, 'a')).toMatchObject(denied);
    await answer();
    expect(h.settled).toEqual(['ask:refused', 'yolo:acknowledged']);
    expect(lives(h)).toHaveLength(1);
  });

  it('keeps the earlier mode after a late refusal', async () => {
    const h = await running();
    const answer = await late(h, 'yolo');
    await answer(new Error('sdk refused'));
    expect(h.settled).toEqual(['yolo:refused']);
    expect(lives(h)).toEqual([]);
    expect(await edit(h, 'a')).toEqual({ systemMessage: 'auto-edit' });
  });

  it('proves nothing with a late refusal while an earlier change is open', async () => {
    const h = await running();
    await late(h, 'yolo');
    const second = await late(h, 'ask');
    await second(new Error('sdk refused'));
    expect(h.settled).toEqual([]);
    expect(await edit(h, 'a')).toMatchObject(denied);
  });

  it('ignores an answer after the stop', async () => {
    const h = await running();
    const answer = await late(h, 'yolo');
    await h.handle.stop();
    await answer();
    expect(h.settled).toEqual([]);
    expect(lives(h)).toEqual([]);
  });
});

describe('createEditFence', () => {
  it('refuses the change when a released edit does not drain', async () => {
    const fence = createEditFence({ drainMs: 5 });
    await fence.enter('a');
    const apply = jest.fn(async () => undefined);
    await expect(fence.change(apply)).rejects.toThrow('in time');
    expect(apply).not.toHaveBeenCalled();
    expect(await fence.enter('b')).toBe(true);
  });

  it('denies edits after a setter without an answer, until a change is confirmed', async () => {
    const fence = createEditFence({ ackMs: 5 });
    await expect(
      fence.change(() => new Promise<void>(() => undefined)),
    ).rejects.toThrow('in time');
    expect(await fence.enter('a')).toBe(false);
    await fence.change(async () => undefined);
    expect(await fence.enter('a')).toBe(true);
  });

  it('releases a held edit as denied on close and on cancellation', async () => {
    const fence = createEditFence();
    await fence.enter('a');
    const change = fence.change(async () => undefined);
    await flush();
    const cancelled = new AbortController();
    const first = fence.enter('b', cancelled.signal);
    const second = fence.enter('c');
    cancelled.abort();
    expect(await first).toBe(false);
    fence.close();
    expect(await second).toBe(false);
    await expect(change).rejects.toThrow('stopped');
  });
});

describe('turns and the end of work', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('publishes the session once and ends the work at the root boundary', async () => {
    const h = await running();
    h.bound().observe(result());
    h.bound().observe(state('idle'));
    await jest.advanceTimersByTimeAsync(0);
    expect(h.items.slice(2)).toEqual([
      { kind: 'session', sessionId: SESSION },
      { kind: 'turn-ended', cycle: 0, reason: 'success', outstanding: 0 },
      { kind: 'processes', records: [{ pid: 10, startedAt: 100 }] },
      { kind: 'ended', reason: 'Completed' },
    ]);
    expect(h.table.size).toBe(0);
    expect(await h.handle.stop()).toBe('ended');
    // No process is left, so an idle change needs no SDK.
    expect(await h.handle.change('yolo', id('op'))).toMatchObject({
      revision: 2,
      confirmed: { mode: 'yolo' },
    });
    expect(h.setter).not.toHaveBeenCalled();
  });

  it('keeps the process while a child works and counts its wake once', async () => {
    const h = await running();
    h.bound().observe(tasks('child'));
    h.bound().observe(result());
    h.bound().observe(state('idle'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(h.table.size).toBe(1);
    h.bound().observe(tasks());
    h.bound().observe(state('running'));
    h.bound().observe(message({ type: 'assistant' }));
    await jest.advanceTimersByTimeAsync(60_000);
    h.bound().observe(result());
    h.bound().observe(state('idle'));
    await jest.advanceTimersByTimeAsync(0);
    expect(h.items.slice(3)).toEqual([
      { kind: 'turn-ended', cycle: 0, reason: 'success', outstanding: 1 },
      { kind: 'background', outstanding: 0 },
      { kind: 'wake', cycle: 1 },
      { kind: 'turn-ended', cycle: 1, reason: 'success', outstanding: 0 },
      expect.objectContaining({ kind: 'processes' }),
      { kind: 'ended', reason: 'Completed' },
    ]);
  });

  it('counts scheduled wake-ups as outstanding work', async () => {
    const h = await running();
    await h.hook('Stop', { background_tasks: [], session_crons: [{}] });
    h.bound().observe(result());
    h.bound().observe(state('idle'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(h.items.at(-1)).toMatchObject({
      kind: 'turn-ended',
      outstanding: 1,
    });
  });

  /** Submits the first input, and holds it at its last settings check. */
  async function submitting() {
    const h = setup();
    const handle = h.engine.prepare(input(), h.emit);
    await handle.ready;
    let release = (): void => undefined;
    h.query.getSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ applied: { effort: 'max' } });
        }),
    );
    const submitted = handle.submit('hello');
    await flush();
    expect(h.query.getSettings).toHaveBeenCalledTimes(2);
    expect(h.session.send).not.toHaveBeenCalled();
    return { ...h, handle, submitted, release };
  }

  it('sends the first input after an idle state during its check', async () => {
    const h = await submitting();
    h.bound().observe(state('idle'));
    await flush();
    h.release();
    await h.submitted;
    expect(h.session.send).toHaveBeenCalledWith('hello');
    expect(h.kinds()).not.toContain('ended');
    expect(h.table.size).toBe(1);
  });

  it('keeps the first turn after an empty task list during its check', async () => {
    const h = await submitting();
    h.bound().observe(tasks());
    h.release();
    await h.submitted;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(h.kinds()).not.toContain('ended');
    expect(h.table.size).toBe(1);
    h.bound().observe(result());
    await jest.advanceTimersByTimeAsync(5_000);
    expect(h.items.at(-1)).toEqual({ kind: 'ended', reason: 'Completed' });
  });

  it('claims no end when a process survives', async () => {
    const h = await running();
    h.survive();
    h.bound().streamEnded();
    await jest.advanceTimersByTimeAsync(0);
    expect(h.kinds()).not.toContain('ended');
    expect(h.errors.map(String).join()).toContain('not proved');
    expect(await h.handle.stop()).toBe('unknown');
  });
});

describe('a stalled process record', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    { phase: 'assignment', snapshot: 1 },
    { phase: 'before interrupt', snapshot: 2 },
    { phase: 'before abort', snapshot: 3 },
    { phase: 'natural finish', snapshot: 2 },
  ])('returns unknown during $phase', async ({ phase, snapshot }) => {
    const h = setup();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let records = 0;
    const handle = h.engine.prepare(input(), async (item) => {
      if ('kind' in item && item.kind === 'processes') {
        records++;
        if (records === snapshot) await gate;
      }
      await h.emit(item);
    });
    if (phase !== 'assignment') await handle.ready;
    if (phase === 'natural finish') {
      await handle.submit('hello');
      h.bound().observe(state('running'));
      h.bound().streamEnded();
    }
    await jest.advanceTimersByTimeAsync(0);
    if (phase === 'assignment' || phase === 'natural finish')
      expect(records).toBe(snapshot);

    const stop = handle.stop();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(records).toBe(snapshot);
    expect(h.cancel).toHaveBeenCalled();
    expect(h.trace).toContain('interrupt');
    expect(h.session.abort).toHaveBeenCalled();
    expect(h.table.size).toBe(0);
    expect(await stop).toBe('unknown');

    // A late write cannot restore proof for an unrecorded interval.
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(h.kinds()).not.toContain('ended');
    expect(await handle.stop()).toBe('unknown');
  });
});

describe('stop', () => {
  it('records before the interrupt and before the abort', async () => {
    const h = await running();
    h.trace.length = 0;
    const [first, second] = [h.handle.stop(), h.handle.stop()];
    expect(await first).toBe('ended');
    expect(await second).toBe('ended');
    expect(h.trace).toEqual([
      'record',
      'cancel',
      'interrupt',
      'record',
      'abort',
    ]);
  });

  it('interrupts and aborts after a rejected record, and returns unknown', async () => {
    const h = await running();
    h.trace.length = 0;
    h.fail(true);
    expect(await h.handle.stop()).toBe('unknown');
    expect(h.trace).toEqual([
      'record',
      'cancel',
      'interrupt',
      'record',
      'abort',
    ]);
    expect(h.table.size).toBe(0);
    h.fail(false);
    expect(await h.handle.stop()).toBe('unknown');
  });

  it('refuses the spawn of a start that was stopped before it', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h: ReturnType<typeof setup> = setup({
      open: async (_input, _settings, binding) => {
        await gate;
        binding.spawn(h.launch);
        return h.session;
      },
    });
    const handle = h.engine.prepare(input(), h.emit);
    await flush();
    expect(await handle.stop()).toBe('ended');
    release();
    await expect(handle.ready).rejects.toThrow('stopped');
    expect(h.spawner.spawn).not.toHaveBeenCalled();
    expect(h.items).toEqual([]);
  });

  it('stops before the session has an ID and ignores the late one', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h: ReturnType<typeof setup> = setup({
      open: async (_input, _settings, binding) => {
        binding.spawn(h.launch);
        binding.attachQuery(h.query);
        await gate;
        binding.observe(state('running'));
        return h.session;
      },
    });
    const handle = h.engine.prepare(input(), h.emit);
    await flush();
    expect(await handle.stop()).toBe('ended');
    release();
    await expect(handle.ready).rejects.toThrow('stopped');
    expect(h.session.abort).toHaveBeenCalledTimes(1);
    expect(h.kinds()).not.toContain('session');
    await expect(handle.submit('hello')).rejects.toThrow('stopped');
  });

  it('answers a recovery of live work with its own evidence', async () => {
    const h = await running();
    const { ref, containerName } = input();
    const owner = { ref, containerName, form: null, records: [] };
    expect(await h.engine.recover(owner)).toBe('ended');
    expect(h.trace).toContain('interrupt');
    expect(await h.engine.recover(owner)).toBe('unknown');
  });
});

it('carries the binding across config copies but not into JSON', () => {
  const binding = {} as RemoteQueryBinding;
  const config = withRemoteQuery({ model: 'm' } as AISessionConfig, binding);
  expect(readRemoteQuery({ ...config })).toBe(binding);
  expect(JSON.stringify(config)).toBe('{"model":"m"}');
  expect(readRemoteQuery(undefined)).toBeUndefined();
});

describe('IdSchema', () => {
  it.each([
    ['one character', 'a', true],
    ['256 characters', 'a'.repeat(256), true],
    ['white space', ' ', true],
    ['256 surrogate pairs', '\u{1F600}'.repeat(256), true],
    ['an empty string', '', false],
    ['257 characters', 'a'.repeat(257), false],
    ['257 surrogate pairs', '\u{1F600}'.repeat(257), false],
    ['a number', 1, false],
    ['null', null, false],
    ['undefined', undefined, false],
  ])('checks %s like the worker protocol', (_name, value, accepted) => {
    const parsed = IdSchema.safeParse(value);
    expect(parsed.success).toBe(accepted);
    if (parsed.success) expect(parsed.data).toBe(value);
  });
});

it('ignores a session ID that the worker protocol would refuse', async () => {
  const h = setup();
  await h.engine.prepare(input(), h.emit).ready;
  h.bound().observe(
    message({ ...state('running'), session_id: 'a'.repeat(257) }),
  );
  await flush();
  expect(h.kinds()).not.toContain('session');
  h.bound().observe(state('running'));
  await flush();
  expect(h.kinds()).toContain('session');
});

it('reports no spawn attempt after an open refusal', async () => {
  const refusal = new Error('refused');
  const h = setup({
    open: async () => {
      throw refusal;
    },
  });
  const handle = h.engine.prepare(input(), h.emit);
  await expect(handle.ready).rejects.toBe(refusal);
  expect(handle.spawnAttempted).toBe(false);
  await handle.stop();
});
it('records a spawn attempt even when the spawner throws', async () => {
  const failure = new Error('spawn failed');
  const h = setup({
    spawner: {
      spawn: () => {
        throw failure;
      },
    },
  });
  const handle = h.engine.prepare(input(), h.emit);
  await expect(handle.ready).rejects.toBe(failure);
  expect(handle.spawnAttempted).toBe(true);
  await handle.stop();
});
