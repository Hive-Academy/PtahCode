import 'reflect-metadata';
import { REMOTE_ACCESS_RPC_METHOD_NAMES } from '@ptah-extension/shared';
import { checkRemoteRpc } from './policy/remote-rpc-gate';
import { RemoteAccessRpcHandlers } from './remote-access-rpc.handlers';
import type { RemoteAccessService } from './service/remote-access.service';
import { currentRpcSource } from '@ptah-extension/rpc-handlers';
jest.mock('@ptah-extension/rpc-handlers', () => ({
  currentRpcSource: jest.fn(() => ({ kind: 'desktop' })),
}));
jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: { RPC_HANDLER: Symbol() },
}));
it('guards and validates all ten admin methods and returns only the selected reply', async () => {
  const methods = new Map<string, (raw: unknown) => Promise<unknown>>();
  const service = Object.fromEntries(
    RemoteAccessRpcHandlers.METHODS.map((name) => [
      name.split(':')[1],
      jest.fn(() => name),
    ]),
  );
  const registerMethod = jest.fn((name, handler) => {
    methods.set(name, handler as (params: unknown) => Promise<unknown>);
  });
  new RemoteAccessRpcHandlers(
    { registerMethod },
    service as unknown as RemoteAccessService,
  ).register();
  expect(methods.size).toBe(10);
  for (const [name, handler] of methods) {
    await expect(handler({ extra: 1 })).rejects.toThrow();
    const params = name.endsWith('setManualOrigin')
      ? { origin: null, exclusiveUse: false }
      : name.endsWith('confirmManualMappingTarget')
        ? { port: 443, target: 'test', revision: 0 }
        : {};
    await expect(handler(params)).resolves.toBe(name);
  }
  jest
    .mocked(currentRpcSource)
    .mockReturnValue({ kind: 'remote', clientId: 'a', deviceId: 'b' });
  await expect(methods.get('remoteAccess:enable')?.({})).rejects.toThrow(
    'Desktop',
  );
});

it('classifies every device-management method at both gate and handler', async () => {
  const opened = ['remoteAccess:disable', 'remoteAccess:signOutAllDevices'];
  expect(
    REMOTE_ACCESS_RPC_METHOD_NAMES.filter(
      (method) => checkRemoteRpc(method, {}).allow,
    ),
  ).toEqual(opened);
  const methods = new Map<string, (raw: unknown) => Promise<unknown>>();
  const service = Object.fromEntries(
    REMOTE_ACCESS_RPC_METHOD_NAMES.map((name) => [
      name.split(':')[1],
      jest.fn(async () => ({ success: true })),
    ]),
  );
  new RemoteAccessRpcHandlers(
    {
      registerMethod: (name, handler) => {
        methods.set(name, handler as (params: unknown) => Promise<unknown>);
      },
    },
    service as unknown as RemoteAccessService,
  ).register();
  jest.mocked(currentRpcSource).mockReturnValue({
    kind: 'remote',
    clientId: 'client',
    deviceId: 'device',
  });
  const signOut = methods.get('remoteAccess:signOutAllDevices');
  if (!signOut) throw new Error('Missing sign-out handler');
  await signOut(Object.create({ resetUnreadableStore: true }));
  expect(service['signOutAllDevices']).toHaveBeenLastCalledWith({});
  for (const method of REMOTE_ACCESS_RPC_METHOD_NAMES) {
    const handler = methods.get(method);
    if (!handler) throw new Error('Unregistered method');
    if (opened.includes(method)) {
      await expect(handler({})).resolves.toEqual({ success: true });
      for (const params of [
        { resetUnreadableStore: true },
        { resetUnreadableStore: false },
        { extra: 1 },
        null,
      ]) {
        expect(checkRemoteRpc(method, params)).toMatchObject({ allow: false });
        await expect(handler(params)).rejects.toThrow(
          'Desktop access required',
        );
      }
    } else {
      expect(checkRemoteRpc(method, {})).toMatchObject({
        allow: false,
        errorCode: 'REMOTE_FORBIDDEN',
      });
      await expect(handler({})).rejects.toThrow('Desktop access required');
      expect(service[method.split(':')[1]]).not.toHaveBeenCalled();
    }
  }
});
