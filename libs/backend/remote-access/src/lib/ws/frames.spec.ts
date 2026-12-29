import {
  AuthFrameSchema,
  RpcCallFrameSchema,
  FireAndForgetFrameSchema,
  RemotePingFrameSchema,
} from './frames';
import { REMOTE_FIRE_AND_FORGET_TYPES } from '../ports';
import { isRemoteFireAndForget } from '../policy/remote-rpc-gate';
it('accepts only strict auth envelopes for v1', () => {
  const auth = { type: 'auth', token: 'secret' };
  for (const extra of [{}, { v: 1 }])
    expect(AuthFrameSchema.safeParse({ ...auth, ...extra }).success).toBe(true);
  for (const extra of [
    { v: 2 },
    { unknown: 1 },
    { token: '' },
    { token: 'x'.repeat(257) },
  ])
    expect(AuthFrameSchema.safeParse({ ...auth, ...extra }).success).toBe(
      false,
    );
});
it('strips extra envelope fields', () => {
  const payload = {
    method: 'session:rename',
    params: { key: 'test' },
    correlationId: '1',
  };
  expect(
    RpcCallFrameSchema.parse({
      type: 'rpc:call',
      payload: { ...payload, extra: true },
      extra: true,
    }),
  ).toEqual({ type: 'rpc:call', payload });
  expect(
    RpcCallFrameSchema.safeParse({
      type: 'rpc:call',
      payload: { ...payload, method: '' },
    }).success,
  ).toBe(false);
});
it('preserves allowed messages and refuses all other types', () => {
  for (const type of REMOTE_FIRE_AND_FORGET_TYPES) {
    expect(isRemoteFireAndForget(type)).toBe(true);
    expect(FireAndForgetFrameSchema.parse({ type, id: '1' })).toEqual({
      type,
      id: '1',
    });
  }
  for (const type of ['auth', 'rpc:call', 'unknown']) {
    expect(isRemoteFireAndForget(type)).toBe(false);
    expect(FireAndForgetFrameSchema.safeParse({ type }).success).toBe(false);
  }
});
it('accepts only strict remote:ping frames with positive safe integer id', () => {
  for (const id of [1, 42, Number.MAX_SAFE_INTEGER]) {
    expect(
      RemotePingFrameSchema.safeParse({ type: 'remote:ping', id }).success,
    ).toBe(true);
  }
  for (const bad of [
    { type: 'remote:ping' },
    { type: 'remote:ping', id: 0 },
    { type: 'remote:ping', id: -1 },
    { type: 'remote:ping', id: 1.5 },
    { type: 'remote:ping', id: Number.MAX_SAFE_INTEGER + 1 },
    { type: 'remote:ping', id: '1' },
    { type: 'remote:ping', id: 1, extra: true },
    { type: 'remote:pong', id: 1 },
  ]) {
    expect(RemotePingFrameSchema.safeParse(bad).success).toBe(false);
  }
});
