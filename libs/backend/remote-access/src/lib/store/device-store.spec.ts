import { AdmissionControl } from '../service/admission-control';
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  chmod,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { atomicWrite, type AtomicWriter } from '../atomic-file';
import {
  AdmissionClosedError,
  DeviceLimitError,
  DeviceStore,
} from './device-store';
import { TOKENS } from '../remote-access.constants';
let dir: string, now: number, admit: boolean, store: DeviceStore;
const clock = { now: () => now };
const input = {
  label: 'my\ndevice',
  originKind: 'tailnet',
  listenerInstanceId: null,
  epochAtCompare: 0,
} as const;
const ctx = { authorityClass: 'tailnet', listenerInstanceId: 'first' } as const;
const local = {
  authorityClass: 'loopback',
  listenerInstanceId: 'first',
} as const;
function open(write?: AtomicWriter) {
  return new DeviceStore(dir, clock, () => admit, write);
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ptah-dev-'));
  now = 100;
  admit = true;
  store = open();
  expect(await store.load()).toBe('missing');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
it('refuses expired sessions read-only and records expiry on default WS verification', async () => {
  const { token, record } = await store.createDevice(input);
  now += TOKENS.idleLifetimeMs;
  const mark = jest.spyOn(store, 'markExpired');
  expect(store.verify(token, { ...ctx, markExpired: false })).toEqual({
    ok: false,
    reason: 'expired',
  });
  expect(mark).not.toHaveBeenCalled();
  expect(store.verify(token, ctx)).toEqual({ ok: false, reason: 'expired' });
  expect(mark).toHaveBeenCalledWith(record.deviceId);
  await mark.mock.results[0].value;
});
it('drain waits for a fire-and-forget expiry save to settle', async () => {
  let writes = 0;
  const slow = async (path: string, content: string) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const result = await atomicWrite(path, content);
    writes++;
    return result;
  };
  store = open(slow);
  expect(await store.load()).toBe('missing');
  const { token } = await store.createDevice(input);
  now += TOKENS.idleLifetimeMs;
  const before = writes;
  expect(store.verify(token, ctx)).toEqual({ ok: false, reason: 'expired' });
  await store.drain();
  expect(writes).toBe(before + 1);
});
it('refuses a second device once the first confirms', async () => {
  const { token, record } = await store.createDevice(input);
  await store.confirmDevice(record.deviceId);
  expect(store.hasBlockingDevice()).toBe(true);
  await expect(store.createDevice(input)).rejects.toThrow(DeviceLimitError);
  expect(store.liveRecordCount()).toBe(1);
  const restart = open();
  expect(await restart.load()).toBe('ok');
  expect(restart.liveRecordCount()).toBe(1);
  expect(restart.verify(token, ctx)).toMatchObject({ ok: true });
});
it('atomically replaces an unconfirmed device immediately', async () => {
  const { token } = await store.createDevice(input);
  expect(store.hasBlockingDevice()).toBe(false);
  const replacement = await store.createDevice(input);
  await store.load();
  expect(store.verify(token, ctx)).toEqual({ ok: false, reason: 'revoked' });
  expect(store.verify(replacement.token, ctx)).toMatchObject({ ok: true });
  expect(store.liveRecordCount()).toBe(1);
});
it('persists first confirmation and keeps the slot across reconnect and restart', async () => {
  const { record } = await store.createDevice(input);
  const confirmedAt = ++now;
  await store.confirmDevice(record.deviceId);
  await store.load();
  now++;
  expect(await store.confirmDevice(record.deviceId)).toMatchObject({
    ok: true,
    record: { confirmedAt },
  });
  await expect(store.createDevice(input)).rejects.toThrow(DeviceLimitError);
});
it.each([false, true])(
  'protects legacy records regardless of recorded activity, touched=%s',
  async (touched) => {
    const { record } = await store.createDevice(input);
    delete record.confirmedAt;
    if (touched) record.lastSeenAt++;
    await writeFile(
      store.path,
      JSON.stringify({
        version: 1,
        credentialEpoch: 0,
        devices: [record],
      }),
    );
    expect(await store.load()).toBe('ok');
    now++;
    expect(store.hasBlockingDevice()).toBe(true);
    await expect(store.createDevice(input)).rejects.toThrow(DeviceLimitError);
  },
);
it('rejects confirmation after expiry or a queued epoch change', async () => {
  const { record } = await store.createDevice(input);
  now += TOKENS.idleLifetimeMs;
  expect(await store.confirmDevice(record.deviceId)).toEqual({
    ok: false,
    reason: 'expired',
  });
  const bump = store.bumpEpoch('manual');
  const login = store.confirmDevice(record.deviceId);
  await bump;
  expect(await login).toEqual({ ok: false, reason: 'revoked' });
});
it.each(['before-rename', 'after-rename'] as const)(
  'reports only committed revocations on %s replacement failure',
  async (stage) => {
    const { record, token } = await store.createDevice(input);
    const onRevoked = jest.fn();
    let first = true;
    const write: AtomicWriter = async (path, data) => {
      if (!first) return atomicWrite(path, data);
      first = false;
      if (stage === 'after-rename') await atomicWrite(path, data);
      return { ok: false, stage };
    };
    store = new DeviceStore(dir, clock, () => admit, write, onRevoked);
    await store.load();
    await expect(store.createDevice(input)).rejects.toThrow(stage);
    // Drain any queued revocation of the token that was never handed out.
    await store.load();
    if (stage === 'before-rename') {
      expect(onRevoked).not.toHaveBeenCalled();
      expect(store.verify(token, ctx).ok).toBe(true);
    } else {
      expect(onRevoked.mock.calls).toEqual([[record.deviceId]]);
      expect(store.liveRecordCount()).toBe(0);
    }
  },
);
it('keeps only the last of two concurrent unconfirmed creations', async () => {
  const [first, second] = await Promise.all([
    store.createDevice(input),
    store.createDevice(input),
  ]);
  expect(store.verify(first.token, ctx)).toMatchObject({ reason: 'revoked' });
  expect(store.verify(second.token, ctx).ok).toBe(true);
  const restart = open();
  expect(await restart.load()).toBe('ok');
  expect(restart.liveRecordCount()).toBe(1);
});
it('saves only metadata in owner-only storage, in queue order', async () => {
  const creation = store.createDevice(input);
  const bump = store.bumpEpoch('origin-changed');
  const { token, record } = await creation;
  await bump;
  expect(record.label).toBe('mydevice');
  expect(store.epoch).toBe(1);
  expect(store.verify(token, ctx)).toEqual({ ok: false, reason: 'revoked' });
  expect(store.verify(token, local)).toEqual({ ok: false, reason: 'revoked' });
  await expect(store.createDevice(input)).rejects.toThrow();
  const raw = await readFile(store.path, 'utf8');
  expect(raw).not.toContain(token.split('.')[2]);
  expect(raw).toContain(record.tokenHash);
  if (process.platform !== 'win32') {
    expect((await stat(store.path)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(store.path))).mode & 0o777).toBe(0o700);
  }
  const restart = open();
  expect(await restart.load()).toBe('ok');
  expect(restart.verify(token, ctx)).toMatchObject({ reason: 'revoked' });
  now += 31 * 86400000;
  await restart.bumpEpoch('manual');
  expect(await readFile(store.path, 'utf8')).not.toContain(record.deviceId);
});
it('checks secret, admission, kind, listener instance and expiry in order across restart', async () => {
  const { token, record } = await store.createDevice(input);
  await store.confirmDevice(record.deviceId);
  // A store saved before the one-device limit can still hold one record of
  // each kind; admit the second here to cover that state.
  jest.spyOn(store, 'hasBlockingDevice').mockReturnValueOnce(false);
  const loop = await store.createDevice({
    ...input,
    originKind: 'loopback',
    listenerInstanceId: 'first',
  });
  expect(store.liveRecordCount()).toBe(2);
  expect(store.liveRecordCount('loopback')).toBe(1);
  admit = false;
  expect(store.verify(token, local)).toMatchObject({ reason: 'revoked' });
  expect(
    store.verify(
      token.split('.').slice(0, 2).join('.') + '.' + 'A'.repeat(43),
      ctx,
    ),
  ).toMatchObject({ reason: 'invalid' });
  admit = true;
  const restart = open();
  await restart.load();
  expect(restart.verify(token, local)).toMatchObject({ reason: 'invalid' });
  expect(
    restart.verify(loop.token, { ...local, listenerInstanceId: 'second' }),
  ).toMatchObject({ reason: 'revoked' });
  await restart.revokeStaleLoopback('second');
  expect(restart.verify(loop.token, local)).toMatchObject({
    reason: 'revoked',
  });
  expect(
    restart.verify(token, { ...ctx, listenerInstanceId: 'second' }).ok,
  ).toBe(true);
  now += TOKENS.idleLifetimeMs;
  expect(restart.verify(token, ctx)).toMatchObject({ reason: 'expired' });
  await restart.load();
  expect(restart.liveRecordCount()).toBe(0);
});
it('persists last seen at most once per minute without extending absolute expiry', async () => {
  const writer = jest.fn(atomicWrite);
  store = open(writer);
  await store.load();
  const { token, record } = await store.createDevice(input);
  for (const delta of [30000, 30000, 10]) {
    now += delta;
    store.touch(record.deviceId, now);
  }
  await store.load();
  expect(writer).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 2; i++) {
    now += 13 * 86400000;
    store.touch(record.deviceId, now);
  }
  now = record.absoluteExpiresAt;
  expect(store.verify(token, ctx)).toMatchObject({ reason: 'expired' });
  await store.load();
});
it('preserves corrupt or insecure data until explicit reset', async () => {
  const { token } = await store.createDevice(input);
  if (process.platform !== 'win32') {
    await chmod(store.path, 0o640);
    expect(await store.load()).toBe('unreadable');
    await chmod(store.path, 0o600);
  }
  await writeFile(store.path, '{');
  expect(await store.load()).toBe('unreadable');
  expect(store.verify(token, ctx)).toMatchObject({ reason: 'invalid' });
  await expect(store.createDevice(input)).rejects.toThrow();
  expect(await readFile(store.path, 'utf8')).toBe('{');
  await store.resetUnreadable();
  expect(await store.load()).toBe('ok');
  expect(store.liveRecordCount()).toBe(0);
});
it('retains an uncertain epoch, refuses a new token and queues revocation', async () => {
  const { token } = await store.createDevice(input);
  let writes = 0;
  store = open(async (path, data) => {
    await atomicWrite(path, data);
    return ++writes <= 2 ? { ok: false, stage: 'after-rename' } : { ok: true };
  });
  await store.load();
  await expect(store.bumpEpoch('manual')).rejects.toThrow('after-rename');
  expect(store.epoch).toBe(1);
  expect(store.verify(token, ctx)).toMatchObject({ reason: 'revoked' });
  await expect(
    store.createDevice({ ...input, epochAtCompare: 1 }),
  ).rejects.toThrow('after-rename');
  expect(store.liveRecordCount()).toBe(0);
  await store.load();
  expect(writes).toBe(3);
  expect(store.liveRecordCount()).toBe(0);
});
it('refuses verification and issuance while a manual bump is in flight', async () => {
  const control = new AdmissionControl({
    closeAll: jest.fn(),
    cancelCode: jest.fn(),
    allowlist: { suspend: jest.fn(), restoreAfterManualSignOut: jest.fn() },
    stopAccepting: jest.fn(),
    fallback: jest.fn(),
    bumpEpoch: (reason) => store.bumpEpoch(reason),
  });
  store = new DeviceStore(dir, clock, () => control.canAdmit());
  await store.load();
  const { token } = await store.createDevice(input);
  const before = control.generation;
  const pending = control.revoke('manual');
  expect(store.verify(token, ctx)).toMatchObject({ reason: 'revoked' });
  expect(control.isCurrent(before)).toBe(false);
  await expect(store.createDevice(input)).rejects.toThrow(AdmissionClosedError);
  expect(await pending).toBe('saved');
  expect(control.isCurrent(before)).toBe(false);
  expect(store.verify(token, ctx)).toMatchObject({ reason: 'revoked' });
  expect(store.liveRecordCount()).toBe(0);
});
it('keeps the old epoch when rename fails, and the queue recovers', async () => {
  const { token } = await store.createDevice(input);
  let fail = true;
  store = open((path, data) =>
    fail
      ? Promise.resolve({ ok: false, stage: 'before-rename' })
      : atomicWrite(path, data),
  );
  await store.load();
  await expect(store.bumpEpoch('manual')).rejects.toThrow('before-rename');
  expect(store.epoch).toBe(0);
  fail = false;
  await store.bumpEpoch('manual');
  expect(store.verify(token, ctx)).toMatchObject({ reason: 'revoked' });
});
