import 'reflect-metadata';

const clearStorageData = jest.fn(async () => undefined);
jest.mock('electron', () => ({
  session: { defaultSession: { clearStorageData } },
}));

import { container } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type ISpaceHost,
} from '@ptah-extension/platform-core';
import {
  createMockSecretStorage,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { spaceConnectionHost } from '../spaces/space-connection-store';
import { registerSpaceHost } from './space-composition';

it('binds one Space host that clears the origin of a removed connection', async () => {
  const child = container.createChildContainer();
  child.registerInstance(
    PLATFORM_TOKENS.STATE_STORAGE,
    createMockStateStorage(),
  );
  child.registerInstance(
    PLATFORM_TOKENS.SECRET_STORAGE,
    createMockSecretStorage(),
  );
  registerSpaceHost(child, {
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger);

  const host = child.resolve<ISpaceHost>(PLATFORM_TOKENS.SPACE_HOST);
  expect(child.resolve(PLATFORM_TOKENS.SPACE_HOST)).toBe(host);
  const saved = await host.saveConnection({
    name: 'Desk',
    serverUrl: 'https://app.example.com/mcp',
  });
  if (!saved.ok) throw new Error(saved.reason);
  const { id, serverUrl } = saved.connection;
  expect(await host.removeConnection(id)).toEqual({ ok: true, warning: null });
  expect(clearStorageData).toHaveBeenCalledWith({
    origin: `ptah-space://${spaceConnectionHost(id, serverUrl)}`,
  });
});
