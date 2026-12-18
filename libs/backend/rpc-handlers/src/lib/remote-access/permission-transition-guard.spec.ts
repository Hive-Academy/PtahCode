import 'reflect-metadata';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  GuardReentryError,
  PermissionTransitionGuard,
  type GuardTransaction,
} from './permission-transition-guard';
import { INTERNAL_SOURCE } from './rpc-caller-context';

const remote = {
  kind: 'remote',
  deviceId: 'device',
  clientId: 'client',
} as const;
const desktop = { kind: 'desktop' } as const;
const warn = jest.fn();
const guard = new PermissionTransitionGuard({ warn });
const enabled = 'autopilot.enabled';
const level = 'autopilot.permissionLevel';

function workspace(values: Record<string, unknown>) {
  return {
    getConfiguration: (_: string, key: string, fallback: unknown) =>
      key in values ? values[key] : fallback,
  } as unknown as IWorkspaceProvider;
}

/** A live toggle from ask to yolo: introduces yolo on the SDK handler. */
function toggleToYolo(values: Record<string, unknown> = {}, sdkLevel = 'ask') {
  return {
    workspace: workspace(values),
    params: { enabled: true, permissionLevel: 'yolo' },
    sdkLevel,
  };
}

beforeEach(() => warn.mockClear());

it('stops only the refused transaction and continues queued work in order', async () => {
  const calls: string[] = [];
  const refused = guard.serialize(
    remote,
    'config:autopilot-toggle',
    async (tx) => {
      calls.push('check');
      guard.evaluate(tx, 'config:autopilot-toggle', () => toggleToYolo());
      calls.push('write');
    },
  );
  const next = guard.serialize(desktop, 'settings:set', async (tx) => {
    guard.evaluate(tx, 'settings:set', () => {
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
    method: 'config:autopilot-toggle',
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
    guard.serialize(remote, 'settings:set', async (tx) =>
      guard.evaluate(tx, 'settings:set', () => {
        throw new Error('secret');
      }),
    ),
  ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
});

it('checks the committed desktop state instead of stale yolo', async () => {
  // Every permission field starts at yolo, so a stale read sees no new yolo.
  const values: Record<string, unknown> = { [enabled]: true, [level]: 'yolo' };
  let sdkLevel = 'yolo';
  const first = guard.serialize(desktop, 'config:autopilot-toggle', async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    values[enabled] = false;
    values[level] = 'ask';
    sdkLevel = 'ask';
  });
  const second = guard.serialize(
    remote,
    'config:autopilot-toggle',
    async (tx) => {
      guard.evaluate(tx, 'config:autopilot-toggle', () =>
        toggleToYolo(values, sdkLevel),
      );
      values[enabled] = true;
      values[level] = 'yolo';
      sdkLevel = 'yolo';
    },
  );
  await first;
  await expect(second).rejects.toMatchObject({
    errorCode: 'REMOTE_YOLO_FORBIDDEN',
  });
  expect(values).toEqual({ [enabled]: false, [level]: 'ask' });
  expect(sdkLevel).toBe('ask');
});

it('allows a remote change that introduces no yolo', async () => {
  await expect(
    guard.serialize(remote, 'config:model-set', async (tx) => {
      guard.evaluate(tx, 'config:model-set', () => ({
        workspace: workspace({ [enabled]: true, [level]: 'auto-edit' }),
        autopilot: false,
      }));
      return 'written';
    }),
  ).resolves.toBe('written');
  expect(warn).not.toHaveBeenCalled();
});

it('refuses a remote evaluation for another method than the transaction', async () => {
  const input = jest.fn(() => ({
    workspace: workspace({}),
    autopilot: false,
  }));
  await expect(
    guard.serialize(remote, 'settings:set', async (tx) =>
      guard.evaluate(tx, 'config:model-set', input),
    ),
  ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
  expect(input).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.any(String), {
    method: 'settings:set',
    deviceId: 'device',
  });
});

it('throws on a desktop or internal method mismatch instead of skipping it', async () => {
  for (const source of [desktop, INTERNAL_SOURCE]) {
    await expect(
      guard.serialize(source, 'config:model-set', async (tx) =>
        guard.evaluate(tx, 'settings:import', () => ({})),
      ),
    ).rejects.toThrow('Permission transaction method mismatch');
  }
  expect(warn).not.toHaveBeenCalled();
});

it('refuses evaluation outside its active transaction', async () => {
  let released: GuardTransaction | undefined;
  await guard.serialize(remote, 'settings:import', async (tx) => {
    released = tx;
  });
  expect(() =>
    guard.evaluate(released as GuardTransaction, 'settings:import', () => ({})),
  ).toThrow('Inactive permission transaction');
});
