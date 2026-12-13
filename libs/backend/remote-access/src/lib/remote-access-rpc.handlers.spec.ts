import 'reflect-metadata';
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
    methods.set(name, handler);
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
