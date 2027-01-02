import type {
  Delivery,
  Intent,
  Owner,
  SendIntent,
} from '@ptah-extension/chat-types';
import {
  RemoteChatAdapter,
  type RemoteChatGrant,
  type UITransport,
} from './remote-chat-adapter';
import { chunk, textDelta } from './testing/machines-fixtures';

const location = {
  machineId: 'm1',
  workerId: 'worker',
  workspaceId: 'space',
  label: 'Desktop',
  workspaceLabel: 'Project',
};
const owner = {
  ownerId: 'view',
  revision: 1,
  target: {
    kind: 'remote',
    location,
    binding: { phase: 'bound', sessionId: 's1' },
  },
} as const satisfies Owner;
const work = { workspaceId: 'space', workId: 'work', generation: 2 };
const grant = {
  owner,
  connectionGeneration: 7,
  work,
} satisfies RemoteChatGrant;
const send: SendIntent = {
  owner,
  op: 'send',
  input: { text: '/review @notes  ', draftRevision: 3 },
};
const delivered: Delivery = { state: 'done' };
const event = (text: string) =>
  chunk(1, textDelta('id', 'msg', text, 'stream'));

describe('RemoteChatAdapter', () => {
  it('blocks without transport even with a valid grant', async () => {
    const adapter = new RemoteChatAdapter(grant, () => grant);
    await expect(adapter.dispatch(send)).resolves.toMatchObject({
      state: 'blocked',
    });
  });

  it('delivers the normalized intent once with a frozen snapshot, independent of labels', async () => {
    const transport = jest
      .fn<ReturnType<UITransport>, Parameters<UITransport>>()
      .mockResolvedValue(delivered);
    const adapter = new RemoteChatAdapter(grant, () => grant, transport);
    const renamed = {
      ...owner,
      target: { ...owner.target, location: { ...location, label: 'other' } },
    };
    await expect(
      adapter.dispatch({ ...send, owner: renamed }),
    ).resolves.toEqual(delivered);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(owner, send);
    const [snapshot, intent] = transport.mock.calls[0];
    expect(snapshot).toBe(intent.owner);
    expect(snapshot).not.toBe(owner);
    expect(Object.isFrozen(snapshot.target)).toBe(true);
  });

  it('blocks local handles, other destinations, raw calls and malformed payloads', async () => {
    const transport = jest.fn();
    const adapter = new RemoteChatAdapter(grant, () => grant, transport);
    const invalid: Intent[] = [
      { owner, op: 'commands', input: { localActionId: 'handle' } },
      { owner, op: 'layout', input: null },
      { ...send, owner: { ...owner, revision: 2 } },
      {
        ...send,
        owner: {
          ...owner,
          target: { kind: 'local', workspaceKey: null, sessionId: null },
        },
      },
      { ...send, input: { ...send.input, draftRevision: -1 } },
      { method: 'session.send', params: {} } as unknown as Intent,
      { ...send, op: 'unexpected' } as unknown as Intent,
      { ...send, input: { ...send.input, controllerId: 'forged' } } as Intent,
    ];
    for (const intent of invalid)
      expect((await adapter.dispatch(intent)).state).toBe('blocked');
    expect(transport).not.toHaveBeenCalled();
  });

  it('checks exact work before stop and answers', async () => {
    const transport = jest.fn().mockResolvedValue(delivered);
    const adapter = new RemoteChatAdapter(grant, () => grant, transport);
    for (const ref of [
      null,
      { ...work, workspaceId: 'other' },
      { ...work, workId: 'old' },
      { ...work, generation: 1 },
    ]) {
      const intents: Intent[] = [
        { owner, op: 'stop', input: { work: ref } },
        {
          owner,
          op: 'permission',
          input: { requestId: 'ask', work: ref, value: { decision: 'allow' } },
        },
        {
          owner,
          op: 'question',
          input: { requestId: 'ask', work: ref, answers: { why: 'yes' } },
        },
      ];
      for (const intent of intents)
        expect((await adapter.dispatch(intent)).state).toBe('blocked');
    }
    expect(transport).not.toHaveBeenCalled();
    await expect(
      adapter.dispatch({ owner, op: 'stop', input: { work } }),
    ).resolves.toEqual(delivered);
  });

  it('discards a late answer result when the work generation advances', async () => {
    let current = grant;
    const adapter = new RemoteChatAdapter(
      grant,
      () => current,
      async () => delivered,
    );
    const pending = adapter.dispatch({
      owner,
      op: 'question',
      input: { requestId: 'ask', work, answers: { why: 'yes' } },
    });
    current = { ...grant, work: { ...work, generation: 3 } };
    expect((await pending).state).toBe('unknown');
  });

  it('fails closed on grant refusal, lookup failure or a replacement connection', async () => {
    const transport = jest.fn();
    for (const resolve of [
      () => null,
      () => {
        throw new Error('unavailable');
      },
      () => ({ ...grant, connectionGeneration: 8 }),
      () => ({ ...grant, owner: { ...owner, revision: 2 } }),
    ]) {
      const adapter = new RemoteChatAdapter(grant, resolve, transport);
      expect((await adapter.dispatch(send)).state).toBe('blocked');
      expect(adapter.projectEvent(grant, event('late'))).toBeNull();
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('blocks duplicate sends during and after delivery but allows a blocked retry', async () => {
    const transport = jest
      .fn()
      .mockResolvedValueOnce({ state: 'blocked', reason: 'offline' })
      .mockResolvedValue(delivered);
    const adapter = new RemoteChatAdapter(grant, () => grant, transport);
    expect((await adapter.dispatch(send)).state).toBe('blocked');
    const pending = adapter.dispatch(send);
    expect((await adapter.dispatch(send)).state).toBe('blocked');
    expect(await pending).toEqual(delivered);
    expect((await adapter.dispatch(send)).state).toBe('blocked');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('never treats late or failed delivery as confirmation or retries it', async () => {
    let current: RemoteChatGrant | null = grant;
    const transport = jest
      .fn()
      .mockResolvedValueOnce(delivered)
      .mockRejectedValueOnce(new Error('offline'));
    const adapter = new RemoteChatAdapter(grant, () => current, transport);
    const pending = adapter.dispatch(send);
    current = null;
    expect((await pending).state).toBe('unknown');
    current = grant;
    expect((await adapter.dispatch(send)).state).toBe('blocked');
    const next = { ...send, input: { ...send.input, draftRevision: 4 } };
    expect((await adapter.dispatch(next)).state).toBe('unknown');
    expect((await adapter.dispatch(next)).state).toBe('blocked');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('rejects stale sources before advancing the per-view cursor', () => {
    const adapter = new RemoteChatAdapter(grant, () => grant);
    for (const stale of [
      { ...owner, ownerId: 'other' },
      { ...owner, revision: 2 },
      {
        ...owner,
        target: {
          ...owner.target,
          binding: { ...owner.target.binding, sessionId: 'other' },
        },
      },
      ...['machineId', 'workerId', 'workspaceId'].map((key) => ({
        ...owner,
        target: { ...owner.target, location: { ...location, [key]: 'other' } },
      })),
    ]) {
      expect(
        adapter.projectEvent({ ...grant, owner: stale }, event('stale')),
      ).toBeNull();
    }
    expect(
      adapter.projectEvent({ ...grant, connectionGeneration: 6 }, event('old')),
    ).toBeNull();
    expect(adapter.projectEvent(grant, event('current'))?.[0].safeText).toBe(
      'current',
    );
  });

  it('isolates a reopened view and ignores late callbacks after release', async () => {
    const old = new RemoteChatAdapter(
      grant,
      () => grant,
      async () => delivered,
    );
    const replacement = new RemoteChatAdapter(grant, () => grant);
    old.projectEvent(grant, event('first'));
    const pending = old.dispatch(send);
    old.release();
    expect((await pending).state).toBe('unknown');
    expect((await old.dispatch(send)).state).toBe('blocked');
    expect(old.projectEvent(grant, event('late'))).toBeNull();
    expect(replacement.projectEvent(grant, event('second'))?.[0].safeText).toBe(
      'second',
    );
  });

  it('blocks a duplicate send from an adapter that was rebuilt for the draft', async () => {
    const transport = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(delivered);
    const rebuild = (scope: RemoteChatGrant, use: UITransport = transport) =>
      new RemoteChatAdapter(scope, () => scope, use);
    expect((await rebuild(grant).dispatch(send)).state).toBe('unknown');
    // Reconnect, then a rebind of the same view.
    const reconnected = { ...grant, connectionGeneration: 8 };
    const rebound = { ...grant, owner: { ...owner, revision: 2 } };
    expect((await rebuild(reconnected).dispatch(send)).state).toBe('blocked');
    expect(
      (await rebuild(rebound).dispatch({ ...send, owner: rebound.owner }))
        .state,
    ).toBe('blocked');
    expect(transport).toHaveBeenCalledTimes(1);
    const other = { ...grant, owner: { ...owner, ownerId: 'other' } };
    await rebuild(other).dispatch({ ...send, owner: other.owner });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('frees a draft that a released view saw refused, and keeps one whose delivery failed', async () => {
    let settle: (delivery: Delivery) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const transport = jest
      .fn()
      .mockImplementationOnce(
        () => new Promise<Delivery>((resolve) => (settle = resolve)),
      )
      .mockResolvedValueOnce(delivered)
      .mockImplementationOnce(
        () => new Promise<Delivery>((_resolve, reject) => (fail = reject)),
      );
    const old = new RemoteChatAdapter(grant, () => grant, transport);
    const pending = old.dispatch(send);
    old.release();
    settle({ state: 'blocked', reason: 'offline' });
    // The stale view cannot confirm the refusal.
    expect((await pending).state).toBe('unknown');
    const replacement = new RemoteChatAdapter(grant, () => grant, transport);
    expect(await replacement.dispatch(send)).toEqual(delivered);
    expect(transport).toHaveBeenCalledTimes(2);

    const next = { ...send, input: { ...send.input, draftRevision: 4 } };
    const failing = replacement.dispatch(next);
    replacement.release();
    fail(new Error('offline'));
    expect((await failing).state).toBe('unknown');
    const third = new RemoteChatAdapter(grant, () => grant, transport);
    expect((await third.dispatch(next)).state).toBe('blocked');
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('shares submitted drafts between transports of one scope', async () => {
    const draftScope = {};
    const make = () =>
      Object.assign(jest.fn().mockResolvedValue(delivered), { draftScope });
    const [first, second] = [make(), make()];
    await new RemoteChatAdapter(grant, () => grant, first).dispatch(send);
    const adapter = new RemoteChatAdapter(grant, () => grant, second);
    expect((await adapter.dispatch(send)).state).toBe('blocked');
    expect(second).not.toHaveBeenCalled();
  });
});
