import type {
  ChatIPC,
  ChatReply,
  MachineCall,
  PublicMethod,
  Result2,
  Capacity,
} from './remote-chat.types';

type Equal<A, B> = [A, B] extends [B, A] ? true : false;
type Params<K extends PublicMethod> = Extract<
  MachineCall,
  { method: K }
>['params'];

const connection = {
  machineId: 'machine',
  workerId: 'worker',
  connectionGeneration: 1,
};
const view = { ownerId: 'owner', leaseId: 'lease' };
const session = { workspaceId: 'workspace', sessionId: 'session' };

describe('remote chat IPC', () => {
  it('pairs each public method with its own response', () => {
    const methods = [
      'session.start',
      'session.continue',
      'session.attach',
      'session.detach',
      'models.list',
      'session.mode.set',
      'operation.get',
      'work.list',
      'work.watch',
      'work.get',
      'work.policy.set',
      'work.stop',
      'permission.respond',
      'question.respond',
      'capacity.get',
      'capacity.set',
    ] as const;
    const complete: Equal<(typeof methods)[number], PublicMethod> = true;
    const paired: Equal<
      Extract<ChatReply, { method: 'capacity.get' }>['response'],
      Result2<'capacity.get'>
    > = true;
    const capacity: Equal<
      Extract<Result2<'capacity.get'>, { ok: true }>['result'],
      Capacity
    > = true;
    expect([complete, paired, capacity]).toEqual([true, true, true]);
    expect(new Set(methods).size).toBe(16);
  });
  it('binds both subscription operations to a view outside the call', () => {
    const attach = {
      method: 'session.attach',
      params: { ...session, cursorPosition: { epoch: 'epoch', afterSeq: 0 } },
    } as const;
    const detach = { method: 'session.detach', params: session } as const;
    const calls: ChatIPC[] = [
      { ...connection, call: attach, view },
      { ...connection, call: detach, view },
    ];
    expect(calls.map((call) => call.view)).toEqual([view, view]);
  });
});

type Reject<T extends false> = T;
type Accepts<T, U> = [T] extends [U] ? true : false;
type Envelope<K extends PublicMethod> = typeof connection & {
  call: Extract<MachineCall, { method: K }>;
};
type ModeTarget = Params<'session.mode.set'>['target'];
type Keys<T> = T extends unknown ? keyof T : never;

export type StrictFixtures = [
  Reject<Accepts<Envelope<'session.attach'>, ChatIPC>>,
  Reject<Accepts<Envelope<'session.detach'>, ChatIPC>>,
  Reject<Accepts<Envelope<'capacity.get'> & { view: typeof view }, ChatIPC>>,
  Reject<Accepts<'controller.bind', PublicMethod>>,
  Reject<
    Accepts<
      'controllerId',
      Keys<Exclude<MachineCall, { method: 'capacity.get' }>['params']>
    >
  >,
  Reject<Accepts<'controllerId', Keys<ModeTarget>>>,
  Reject<
    Accepts<
      { method: 'capacity.get'; response: Result2<'models.list'> },
      ChatReply
    >
  >,
  Reject<Accepts<{ controllerId: string }, Params<'capacity.get'>>>,
];
