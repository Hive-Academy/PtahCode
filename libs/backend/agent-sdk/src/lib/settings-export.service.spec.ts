import 'reflect-metadata';
import {
  createMockSecretStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { SettingsExportService } from './settings-export.service';

describe('SettingsExportService', () => {
  it('does not read or export Space app keys', async () => {
    const key = 'fixture-app-key-7f3a';
    const secrets = createMockSecretStorage({
      get: async (slot) => (slot.startsWith('ptah.spaces.') ? key : 'other'),
    });
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn() };
    const exported = await new SettingsExportService(
      logger as unknown as Logger,
      secrets,
      createMockWorkspaceProvider(),
    ).collectSettings('electron');
    expect(exported.auth.apiKey).toBe('other');
    expect(
      secrets.get.mock.calls.filter(([slot]) => slot.includes('spaces')),
    ).toEqual([]);
    expect(
      JSON.stringify([
        exported,
        logger.info.mock.calls,
        logger.debug.mock.calls,
      ]),
    ).not.toContain(key);
  });
});
