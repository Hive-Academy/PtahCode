import 'reflect-metadata';
import { app } from 'electron';
import type { DependencyContainer } from 'tsyringe';
import {
  REMOTE_ACCESS_SERVICE,
  type RemoteAccessService,
} from '@ptah-extension/remote-access';
import type { IpcBridge } from '../ipc/ipc-bridge';
import { E2E_REMOTE_PUSH_GLOBAL } from './e2e-remote-push-hook';
import { wireRemoteAccess } from './register-remote-access';

jest.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '0.0.0-test',
  },
}));

describe('wireRemoteAccess', () => {
  const originalE2e = process.env['PTAH_E2E'];
  const originalPush = process.env['PTAH_E2E_REMOTE_PUSH'];

  afterEach(() => {
    delete (globalThis as Record<string, unknown>)[E2E_REMOTE_PUSH_GLOBAL];
    if (originalE2e === undefined) {
      delete process.env['PTAH_E2E'];
    } else {
      process.env['PTAH_E2E'] = originalE2e;
    }
    if (originalPush === undefined) {
      delete process.env['PTAH_E2E_REMOTE_PUSH'];
    } else {
      process.env['PTAH_E2E_REMOTE_PUSH'] = originalPush;
    }
  });

  function wire(): { bridge: IpcBridge } {
    const hub = { deliver: jest.fn() };
    const service = { hub } as unknown as RemoteAccessService;
    const container = {
      registerInstance: jest.fn(),
      resolve: jest.fn((token: unknown) => {
        expect(token).toBe(REMOTE_ACCESS_SERVICE);
        return service;
      }),
    } as unknown as DependencyContainer;
    const bridge = {
      setRemotePushSink: jest.fn(),
      sendToRenderer: jest.fn(() => true),
    } as unknown as IpcBridge;

    wireRemoteAccess(container, bridge);
    expect(bridge.setRemotePushSink).toHaveBeenCalledWith(hub);
    return { bridge };
  }

  it('does not install globalThis.__ptahE2eRemotePush when app.isPackaged is true even with both E2E flags set', () => {
    (app as { isPackaged: boolean }).isPackaged = true;
    process.env['PTAH_E2E'] = '1';
    process.env['PTAH_E2E_REMOTE_PUSH'] = '1';

    wire();

    expect(E2E_REMOTE_PUSH_GLOBAL in globalThis).toBe(false);
  });

  it('installs globalThis.__ptahE2eRemotePush only when app.isPackaged is false and both E2E flags are 1', () => {
    (app as { isPackaged: boolean }).isPackaged = false;
    process.env['PTAH_E2E'] = '1';
    process.env['PTAH_E2E_REMOTE_PUSH'] = '1';

    wire();

    expect(E2E_REMOTE_PUSH_GLOBAL in globalThis).toBe(true);
  });
});
