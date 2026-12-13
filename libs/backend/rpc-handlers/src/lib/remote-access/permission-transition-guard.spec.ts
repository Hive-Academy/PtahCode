import 'reflect-metadata';
import {
  GuardReentryError,
  PermissionTransitionGuard,
} from './permission-transition-guard';
import { INTERNAL_SOURCE } from './rpc-caller-context';
import type { PermissionFields } from './permission-fields';

const remote = {
  kind: 'remote',
  deviceId: 'device',
  clientId: 'client',
} as const;
const desktop = { kind: 'desktop' } as const;
const warn = jest.fn();
const guard = new PermissionTransitionGuard({ warn });
const yolo: PermissionFields = new Map([['live:sdkHandler', 'yolo']]);

it('stops only the refused transaction and continues queued work in order', async () => {
  const calls: string[] = [];
  const refused = guard.serialize(remote, 'toggle', async (tx) => {
    calls.push('check');
    guard.check(tx, () => ({ before: new Map(), after: yolo }));
    calls.push('write');
  });
  const next = guard.serialize(desktop, 'set', async (tx) => {
    guard.check(tx, () => {
      throw new Error('must skip');
    });
    calls.push('desktop');
  });
  await expect(refused).rejects.toMatchObject({
    errorCode: 'REMOTE_YOLO_FORBIDDEN',
  });
  await next;
  expect(calls).toEqual(['check', 'desktop']);
  expect(warn).toHaveBeenCalledWith(expect.any(String), {
    method: 'toggle',
    deviceId: 'device',
  });
});

it('rejects reentry but allows a descendant after release', async () => {
  let child: Promise<number> | undefined;
  await guard.serialize(desktop, 'outer', async (tx) => {
    await expect(
      guard.serialize(remote, 'nested', async () => 0),
    ).rejects.toBeInstanceOf(GuardReentryError);
    child = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
      expect(tx.active).toBe(false);
      return guard.serialize(INTERNAL_SOURCE, 'later', async () => 1);
    });
  });
  await expect(child).resolves.toBe(1);
});

it('fails closed without logging a computation error', async () => {
  await expect(
    guard.serialize(remote, 'set', async (tx) =>
      guard.check(tx, () => {
        throw new Error('secret');
      }),
    ),
  ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
});

it('checks the committed desktop state instead of stale yolo', async () => {
  let fields = yolo;
  const first = guard.serialize(desktop, 'lower', async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    fields = new Map();
  });
  const second = guard.serialize(remote, 'toggle', async (tx) => {
    guard.check(tx, () => ({ before: fields, after: yolo }));
    fields = yolo;
  });
  await first;
  await expect(second).rejects.toMatchObject({
    errorCode: 'REMOTE_YOLO_FORBIDDEN',
  });
  expect(fields.size).toBe(0);
});
