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

  // Wired through setSpaceDocumentSource(registry) -> spaceDocuments.
  registry.register(spaceHost, spaceKey, {
    body: new TextEncoder().encode('<p>ok</p>'),
    mimeType: SPACE_APP_MIME_TYPE,
    serverUrl,
    csp: undefined,
  });
  expect(spaceDocuments.isOpen(spaceHost, spaceKey)).toBe(true);

  expect(await host.removeConnection(id)).toEqual({ ok: true, warning: null });
  expect(clearStorageData).toHaveBeenCalledWith({
    origin: `ptah-space://${spaceHost}`,
  });
  // Step 4 evicted waiting documents for the removed connection's host.
  expect(spaceDocuments.isOpen(spaceHost, spaceKey)).toBe(false);
});
