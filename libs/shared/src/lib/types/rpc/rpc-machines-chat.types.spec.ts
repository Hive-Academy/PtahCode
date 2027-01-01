import { MachinesChatParamsSchema } from './rpc-machines.types';

type Json = Record<string, unknown>;

const connection = {
  machineId: 'm1',
  workerId: 'w1',
  connectionGeneration: 2,
};
const scope = { workspaceId: 'ws1' };
const session = { ...scope, sessionId: 's1' };
const ref = { ...scope, workId: 'k1', generation: 0 };
const command = { operationId: 'op1' };
const view = { ownerId: 'o1', leaseId: 'l1' };
const turn = {
  ...command,
  ...scope,
  prompt: 'hello',
  wait: { questionMs: null, hookMs: 1000 },
  settings: { mode: 'ask', model: 'm', effort: null, catalogRevision: 1 },
};

interface Shape {
  name: string;
  method: string;
  params: Json;
  view?: boolean;
  /** Each replacement must make the params invalid. */
  wrong: Record<string, unknown>[];
  /** Each replacement must keep the params valid. */
  nullable?: Record<string, unknown>[];
}

const SHAPES: Shape[] = [
  {
    name: 'session.attach',
    method: 'session.attach',
    view: true,
    params: {
      ...session,
      cursor: 'c',
      cursorPosition: { epoch: 'e', afterSeq: 3 },
    },
    wrong: [
      { sessionId: 1 },
      { cursor: 1 },
      { cursorPosition: { epoch: 'e' } },
      { cursorPosition: { epoch: 'e', afterSeq: -1 } },
      { cursorPosition: null },
    ],
  },
  {
    name: 'session.detach',
    method: 'session.detach',
    view: true,
    params: session,
    wrong: [{ sessionId: '' }, { workspaceId: null }],
  },
  {
    name: 'session.start',
    method: 'session.start',
    params: turn,
    wrong: [
      { prompt: '' },
      { prompt: null },
      { wait: { questionMs: 0, hookMs: 1000 } },
      { wait: { questionMs: 'x', hookMs: 1000 } },
      { wait: { questionMs: null, hookMs: null } },
      { wait: { questionMs: null, hookMs: 1000, extra: 1 } },
      { settings: { ...turn.settings, mode: 'auto' } },
      { settings: { ...turn.settings, effort: 'huge' } },
      { settings: { ...turn.settings, model: null } },
      { settings: { ...turn.settings, catalogRevision: -1 } },
    ],
    nullable: [
      { wait: { questionMs: 5, hookMs: 1000 } },
      { settings: { ...turn.settings, effort: 'max' } },
    ],
  },
  {
    name: 'session.continue',
    method: 'session.continue',
    params: { ...turn, ...session },
    wrong: [{ sessionId: null }, { prompt: 1 }],
  },
  {
    name: 'models.list',
    method: 'models.list',
    params: scope,
    wrong: [{ workspaceId: null }, { workspaceId: '' }],
  },
  {
    name: 'session.mode.set (work target)',
    method: 'session.mode.set',
    params: { ...command, target: ref, revision: 1, mode: 'plan' },
    wrong: [
      { target: { ...ref, generation: -1 } },
      { target: null },
      { mode: null },
      { revision: 1.5 },
    ],
  },
  {
    name: 'session.mode.set (session target)',
    method: 'session.mode.set',
    params: { ...command, target: session, revision: 1, mode: 'yolo' },
    wrong: [{ target: { workspaceId: 'ws1' } }, { target: null }],
  },
  {
    name: 'operation.get',
    method: 'operation.get',
    params: { ...command, workspaceId: 'ws1' },
    wrong: [{ workspaceId: 1 }, { workspaceId: '' }, { operationId: null }],
    nullable: [{ workspaceId: null }],
  },
  {
    name: 'work.list',
    method: 'work.list',
    params: { cursor: 'c' },
    wrong: [{ cursor: null }, { cursor: '' }],
  },
  {
    name: 'work.watch',
    method: 'work.watch',
    params: { epoch: 'e', revision: 0 },
    wrong: [{ epoch: '' }, { revision: null }, { revision: -1 }],
  },
  {
    name: 'work.get',
    method: 'work.get',
    params: ref,
    wrong: [{ workId: null }, { generation: 'x' }],
  },
  {
    name: 'work.policy.set',
    method: 'work.policy.set',
    params: { ...command, ...ref, questionMs: 100 },
    wrong: [{ questionMs: 0 }, { questionMs: 'x' }, { questionMs: undefined }],
    nullable: [{ questionMs: null }],
  },
  {
    name: 'work.stop',
    method: 'work.stop',
    params: { ...command, ...ref },
    wrong: [{ operationId: '' }, { workId: 1 }],
  },
  {
    name: 'permission.respond (allow)',
    method: 'permission.respond',
    params: {
      ...command,
      ...ref,
      requestId: 'r1',
      value: { decision: 'always' },
    },
    wrong: [
      { value: { decision: 'maybe' } },
      { value: { decision: 'allow', reason: 'x' } },
      { value: null },
      { requestId: null },
    ],
  },
  {
    name: 'permission.respond (deny)',
    method: 'permission.respond',
    params: {
      ...command,
      ...ref,
      requestId: 'r1',
      value: { decision: 'deny', reason: 'no' },
    },
    wrong: [{ value: { decision: 'deny', reason: 1 } }, { value: {} }],
  },
  {
    name: 'question.respond',
    method: 'question.respond',
    params: { ...command, ...ref, requestId: 'r1', answers: { q: 'a' } },
    wrong: [{ answers: { q: 1 } }, { answers: null }, { answers: [] }],
  },
  {
    name: 'capacity.get',
    method: 'capacity.get',
    params: {},
    wrong: [{ extra: 1 }],
  },
  {
    name: 'capacity.set',
    method: 'capacity.set',
    params: { ...command, limit: 2 },
    wrong: [{ limit: -1 }, { limit: null }],
  },
];

function input(shape: Shape, params: Json = shape.params): Json {
  return {
    ...connection,
    call: { method: shape.method, params },
    ...(shape.view ? { view } : {}),
  };
}

describe('machines:chat params schema', () => {
  describe.each(SHAPES)('$name', (shape) => {
    it('accepts the valid call and returns it unchanged', () => {
      const value = input(shape);
      const parsed = MachinesChatParamsSchema.safeParse(value);
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(value);
    });

    it.each([
      ['an extra key at the top', (v: Json) => ({ ...v, controllerId: 'c' })],
      [
        'an extra key on the call',
        (v: Json) => ({ ...v, call: { ...(v['call'] as Json), x: 1 } }),
      ],
      [
        'an extra key in the params',
        (v: Json) => {
          const call = v['call'] as { params: Json };
          return { ...v, call: { ...call, params: { ...call.params, x: 1 } } };
        },
      ],
      ['a missing worker', (v: Json) => ({ ...v, workerId: undefined })],
      ['a missing call', (v: Json) => ({ ...v, call: undefined })],
    ])('refuses %s', (_name, mutate) => {
      expect(
        MachinesChatParamsSchema.safeParse(mutate(input(shape))).success,
      ).toBe(false);
    });

    it('refuses the view lease on a call that takes none, and requires it on one that does', () => {
      const withView = { ...input(shape), view };
      const noView = input(shape);
      delete noView['view'];
      expect(MachinesChatParamsSchema.safeParse(withView).success).toBe(
        shape.view === true,
      );
      expect(MachinesChatParamsSchema.safeParse(noView).success).toBe(
        shape.view !== true,
      );
    });

    it.each(shape.wrong.map((change) => [JSON.stringify(change), change]))(
      'refuses a wrong nested value %s',
      (_label, change) => {
        const params = { ...shape.params, ...(change as Json) };
        expect(
          MachinesChatParamsSchema.safeParse(input(shape, params)).success,
        ).toBe(false);
      },
    );

    it('accepts null only where it was allowed before', () => {
      for (const change of shape.nullable ?? []) {
        const params = { ...shape.params, ...change };
        expect(
          MachinesChatParamsSchema.safeParse(input(shape, params)).success,
        ).toBe(true);
      }
    });
  });

  it('refuses a call that is not a member, and a renderer-supplied profile', () => {
    for (const method of ['controller.bind', 'capacity.delete', '']) {
      expect(
        MachinesChatParamsSchema.safeParse({
          ...connection,
          call: { method, params: {} },
        }).success,
      ).toBe(false);
    }
    expect(
      MachinesChatParamsSchema.safeParse({
        ...connection,
        profile: 2,
        call: { method: 'capacity.get', params: {} },
      }).success,
    ).toBe(false);
  });

  it('refuses a view lease with another call method', () => {
    expect(
      MachinesChatParamsSchema.safeParse({
        ...connection,
        view,
        call: { method: 'work.get', params: ref },
      }).success,
    ).toBe(false);
  });
});
