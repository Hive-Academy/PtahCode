import 'reflect-metadata';

jest.mock('electron', () => ({
  app: {
    getVersion: jest.fn(() => '2.1.5'),
    getPreferredSystemLanguages: jest.fn(() => ['ar-EG', 'en-US']),
    getLocale: jest.fn(() => 'en-US'),
  },
  session: {
    defaultSession: { clearStorageData: jest.fn(async () => undefined) },
  },
}));

import { app, session } from 'electron';
import { container } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type ISpaceHost,
} from '@ptah-extension/platform-core';
import {
  createMockSecretStorage,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  SPACE_STATE_SERVICE,
  SpaceStateService,
} from '@ptah-extension/vscode-lm-tools';
import { AppConnectionManager } from '../spaces/app-connection-manager';
import { spaceConnectionHost } from '../spaces/space-connection-store';
import { SpaceDocumentRegistry } from '../spaces/space-document-registry';
import { SPACE_APP_MIME_TYPE } from '../spaces/space-document-source';
import { spaceDocuments } from '../spaces/space-frame-host';
import { registerSpaceHost } from './space-composition';

it('registers SpaceDocumentRegistry, AppConnectionManager, document source, and unified ISpaceHost', async () => {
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

  const registry = child.resolve(SpaceDocumentRegistry);
  const manager = child.resolve(AppConnectionManager);
  const host = child.resolve<ISpaceHost>(PLATFORM_TOKENS.SPACE_HOST);
  expect(child.resolve(PLATFORM_TOKENS.SPACE_HOST)).toBe(host);
  expect(registry).toBeInstanceOf(SpaceDocumentRegistry);
  expect(manager).toBeInstanceOf(AppConnectionManager);
  expect('readKey' in (host as unknown as Record<string, unknown>)).toBe(false);

  const saved = await host.saveConnection({
    name: 'Desk',
    serverUrl: 'https://app.example.com/mcp',
  });
  if (!saved.ok) throw new Error(saved.reason);
  const { id, serverUrl } = saved.connection;
  const spaceHost = spaceConnectionHost(id, serverUrl);
  const spaceKey = 'a'.repeat(16);

  jest.spyOn(manager, 'openSpace').mockResolvedValue({
    ok: true,
    instanceId: 'instance',
    spaceId: `${id}:launch`,
    host: spaceHost,
    spaceKey,
    documentUrl: `ptah-space://${spaceHost}/s/${spaceKey}/index.html`,
    manifest: null,
    manifestWarning: null,
    launchResult: {},
    toolInfo: { name: 'launch' },
  });
  const request = { spaceId: `${id}:launch` };
  await expect(host.openSpace(request)).resolves.toMatchObject({
    hostVersion: '2.1.5',
    hostLocale: 'ar-EG',
  });
  jest.mocked(app.getPreferredSystemLanguages).mockReturnValueOnce([]);
  await expect(host.openSpace(request)).resolves.toMatchObject({
    hostVersion: '2.1.5',
    hostLocale: 'en-US',
  });

  // Wired through setSpaceDocumentSource(registry) -> spaceDocuments.
  registry.register(spaceHost, spaceKey, {
    body: new TextEncoder().encode('<p>ok</p>'),
    mimeType: SPACE_APP_MIME_TYPE,
    serverUrl,
    csp: undefined,
  });
  expect(spaceDocuments.isOpen(spaceHost, spaceKey)).toBe(true);

  expect(await host.removeConnection(id)).toEqual({ ok: true, warning: null });
  expect(session.defaultSession.clearStorageData).toHaveBeenCalledWith({
    origin: `ptah-space://${spaceHost}`,
  });
  // Step 4 evicted waiting documents for the removed connection's host.
  expect(spaceDocuments.isOpen(spaceHost, spaceKey)).toBe(false);
});

it.each(['close', 'connection', 'guard'] as const)(
  'pushes %s teardown only to desktop and revokes bound state',
  async (trigger) => {
    const child = container.createChildContainer();
    child.registerInstance(
      PLATFORM_TOKENS.STATE_STORAGE,
      createMockStateStorage(),
    );
    child.registerInstance(
      PLATFORM_TOKENS.SECRET_STORAGE,
      createMockSecretStorage(),
    );
    const sendMessage = jest.fn().mockResolvedValue(undefined);
    child.registerInstance(TOKENS.WEBVIEW_MANAGER, { sendMessage });
    registerSpaceHost(child, {
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger);
    const host = child.resolve<ISpaceHost>(PLATFORM_TOKENS.SPACE_HOST);
    const saved = await host.saveConnection({
      name: 'Desk',
      serverUrl: 'https://app.example.com/mcp',
    });
    if (!saved.ok) throw new Error(saved.reason);
    const manager = child.resolve(AppConnectionManager);
    const registry = child.resolve(SpaceDocumentRegistry);
    const state = child.resolve<SpaceStateService>(SPACE_STATE_SERVICE);
    const instance = {
      instanceId: 'instance',
      spaceId: `${saved.connection.id}:launch`,
      connectionId: saved.connection.id,
      host: spaceConnectionHost(
        saved.connection.id,
        saved.connection.serverUrl,
      ),
      spaceKey: 'a'.repeat(16),
      abortController: new AbortController(),
      openedOrder: 1,
      inFlight: 0,
    };
    manager['instances'].set(instance.instanceId, instance);
    await host.bindSession?.({
      sessionId: 'tab',
      spaceInstanceId: instance.instanceId,
      snapshot: {
        space: { title: 'Desk', origin: 'https://app.example.com' },
        path: '/',
        title: 'Home',
        selection: [],
      },
    });
    if (trigger === 'close')
      await host.closeSpace({ instanceId: instance.instanceId });
    else if (trigger === 'connection')
      await host.removeConnection(saved.connection.id);
    else registry.notifyTeardown(instance.host, instance.spaceKey);
    expect(manager.hasInstance(instance.instanceId)).toBe(false);
    expect(instance.abortController.signal.aborted).toBe(true);
    expect(state.snapshotFor('tab')).toBeUndefined();
    expect(sendMessage).toHaveBeenCalledWith(
      'ptah.main',
      MESSAGE_TYPES.SPACE_TEARDOWN,
      expect.objectContaining({
        host: instance.host,
        spaceKey: instance.spaceKey,
      }),
    );
    expect(
      sendMessage.mock.calls.every(([target]) => target === 'ptah.main'),
    ).toBe(true);
  },
);
