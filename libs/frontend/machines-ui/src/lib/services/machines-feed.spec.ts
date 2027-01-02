import { TestBed } from '@angular/core/testing';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  MachinesFeed,
  parseMachinesEvent,
  parseMachinesState,
} from './machines-feed';

describe('MachinesFeed', () => {
  let feed: MachinesFeed;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    feed = TestBed.inject(MachinesFeed);
  });

  it('handles exactly the two machines push types', () => {
    expect([...feed.handledMessageTypes]).toEqual([
      'machines:event',
      'machines:state',
    ]);
  });

  it('relays every valid event in delivery order, one call per push', () => {
    const seen: number[] = [];
    feed.onEvent((event) => seen.push(event.seq));
    for (const seq of [1, 2, 2, 3]) {
      feed.handleMessage({
        type: MESSAGE_TYPES.MACHINES_EVENT,
        payload: {
          machineId: 'm',
          sessionId: 's',
          epoch: 'e',
          seq,
          type: 'chat:chunk',
          payload: {},
        },
      });
    }
    expect(seen).toEqual([1, 2, 2, 3]);
  });

  it('drops malformed pushes and other message types', () => {
    const onEvent = jest.fn();
    const onState = jest.fn();
    feed.onEvent(onEvent);
    feed.onState(onState);
    feed.handleMessage({ type: MESSAGE_TYPES.MACHINES_EVENT, payload: {} });
    feed.handleMessage({
      type: MESSAGE_TYPES.MACHINES_STATE,
      payload: { machineId: 'm', state: 'broken' },
    });
    feed.handleMessage({ type: 'something:else', payload: {} });
    expect(onEvent).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();
  });

  it('relays chat pushes only to chat listeners and drops unexpected ones', () => {
    const [onChat, onEvent, onState] = [jest.fn(), jest.fn(), jest.fn()];
    const stop = feed.onChat(onChat);
    feed.onEvent(onEvent);
    feed.onState(onState);
    const origin = { workerId: 'w', connectionGeneration: 1, profile: 2 };
    const view = {
      ...origin,
      workspaceId: 'ws',
      sessionId: 's',
      ownerId: 'o',
      leaseId: 'l',
    };
    const event = {
      kind: 'event',
      ...view,
      epoch: 'e',
      seq: 1,
      type: 'chat:chunk',
      payload: {},
    };
    const state = {
      ...origin,
      kind: 'state',
      connected: true,
      workspaceIds: ['ws'],
    };
    const send = (type: string, chat: unknown) =>
      feed.handleMessage({ type, payload: { machineId: 'm', chat } });
    send(MESSAGE_TYPES.MACHINES_EVENT, event);
    send(MESSAGE_TYPES.MACHINES_STATE, state);
    expect(onChat.mock.calls).toEqual([
      [{ machineId: 'm', chat: event }],
      [{ machineId: 'm', chat: state }],
    ]);
    onChat.mockClear();
    send(MESSAGE_TYPES.MACHINES_STATE, event);
    send(MESSAGE_TYPES.MACHINES_EVENT, state);
    send(MESSAGE_TYPES.MACHINES_EVENT, { ...event, profile: 1 });
    send(MESSAGE_TYPES.MACHINES_EVENT, { ...event, leaseId: undefined });
    send(MESSAGE_TYPES.MACHINES_EVENT, { ...event, controllerId: 'c' });
    send(MESSAGE_TYPES.MACHINES_EVENT, null);
    expect(onChat).not.toHaveBeenCalled();
    stop();
    send(MESSAGE_TYPES.MACHINES_EVENT, event);
    expect(onChat).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();
  });

  it('stops relaying after unsubscribe', () => {
    const onState = jest.fn();
    const stop = feed.onState(onState);
    stop();
    feed.handleMessage({
      type: MESSAGE_TYPES.MACHINES_STATE,
      payload: { machineId: 'm', state: 'offline' },
    });
    expect(onState).not.toHaveBeenCalled();
  });
});

describe('parseMachinesEvent', () => {
  const valid = {
    machineId: 'm',
    sessionId: 's',
    epoch: 'e',
    seq: 1,
    type: 'chat:chunk',
    payload: { x: 1 },
  };

  it('keeps the restart flag of a replay and ignores any other value', () => {
    expect(parseMachinesEvent({ ...valid, restart: true })).toEqual({
      ...valid,
      restart: true,
    });
    expect(parseMachinesEvent({ ...valid, restart: 'yes' })).toEqual(valid);
    expect(parseMachinesEvent({ ...valid, restart: false })).toEqual(valid);
  });

  it('accepts a valid event and passes its payload through', () => {
    expect(parseMachinesEvent(valid)).toEqual(valid);
  });

  it.each([
    { ...valid, seq: 0 },
    { ...valid, seq: 1.5 },
    { ...valid, epoch: '' },
    { ...valid, type: 3 },
    [],
  ])('rejects %p', (payload) => {
    expect(parseMachinesEvent(payload)).toBeNull();
  });
});

describe('parseMachinesState', () => {
  it('keeps valid optional fields, including a known reason', () => {
    expect(
      parseMachinesState({
        machineId: 'm',
        state: 'unpaired',
        nextRetryAt: 5,
        lastSeenAt: 4,
        reason: 're-pair-required',
        versions: {
          local: { ptahVersion: '1.0.0', protocol: { min: 1, max: 2 } },
        },
      }),
    ).toEqual({
      machineId: 'm',
      state: 'unpaired',
      nextRetryAt: 5,
      lastSeenAt: 4,
      reason: 're-pair-required',
      versions: {
        local: { ptahVersion: '1.0.0', protocol: { min: 1, max: 2 } },
      },
    });
  });

  it('leaves out malformed optional fields and unknown reasons', () => {
    expect(
      parseMachinesState({
        machineId: 'm',
        state: 'offline',
        nextRetryAt: 'soon',
        reason: 'made-up',
        versions: { local: { ptahVersion: 1 } },
      }),
    ).toEqual({ machineId: 'm', state: 'offline' });
  });
});

describe('revisioned machine state', () => {
  const security = {
    revision: 9,
    profileState: 'configured',
    profile: { preset: 'strict', overrides: {} },
    pairing: 'paired',
    trust: 'changed',
    tunnel: 'verified',
    keyring: 'available',
    credentialStorage: 'keyring',
  };
  const state = { machineId: 'm', state: 'offline', security };

  it('delivers security and connectivity independently and releases the listener', () => {
    const feed = new MachinesFeed();
    const listener = jest.fn();
    const stop = feed.onState(listener);
    const envelope = { type: MESSAGE_TYPES.MACHINES_STATE, payload: state };
    feed.handleMessage(envelope);
    stop();
    feed.handleMessage(envelope);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(state);
  });

  it.each([
    { ...state, security: { ...security, revision: -1 } },
    { ...state, security: { ...security, revision: 1.5 } },
    { ...state, security: { ...security, tunnel: 'unknown' } },
    { ...state, security: { ...security, profile: undefined } },
    { ...state, security: { ...security, token: 'unexpected' } },
    { ...state, security: null },
    {
      ...state,
      versions: { local: { ptahVersion: '1', protocol: { min: 4, max: 1 } } },
    },
  ])('rejects the entire malformed revisioned push %#', (payload) => {
    const feed = new MachinesFeed();
    const listener = jest.fn();
    feed.onState(listener);
    feed.handleMessage({ type: MESSAGE_TYPES.MACHINES_STATE, payload });
    expect(listener).not.toHaveBeenCalled();
  });
});
