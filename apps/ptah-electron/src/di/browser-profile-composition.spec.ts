import 'reflect-metadata';

jest.mock(
  '../../../../libs/backend/workspace-intelligence/src/ast/wasm-bundle-dir',
  () => ({ BUNDLE_DIR: '', resolveWasmPath: (filename: string) => filename }),
);

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { container as root, type DependencyContainer } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
} from '@ptah-extension/cli-agent-runtime';
import {
  FILE_BASED_SETTINGS_DEFAULTS,
  PLATFORM_TOKENS,
  PtahFileSettingsManager,
} from '@ptah-extension/platform-core';
import {
  BROWSER_PROFILE_ADMIN_TOKEN,
  type IBrowserProfileAdmin,
} from '@ptah-extension/rpc-handlers';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  BROWSER_PROFILE_HOST_TOKEN,
  type BrowserProfileRuntime,
} from '@ptah-extension/vscode-lm-tools';
import {
  registerBrowserProfileHost,
  startBrowserProfileHost,
} from './browser-profile-composition';

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as unknown as Logger;

describe('browser profile host', () => {
  let dir: string;
  let container: DependencyContainer;
  let manager: PtahFileSettingsManager;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-host-'));
    manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS, dir);
    const values = new Map<string, string>();
    container = root.createChildContainer();
    container.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: { fileSettings: manager },
    });
    container.register(PLATFORM_TOKENS.PLATFORM_INFO, {
      useValue: { globalStoragePath: dir },
    });
    container.register(PLATFORM_TOKENS.SECRET_STORAGE, {
      useValue: {
        get: async (key: string) => values.get(key),
        storeProtected: async (key: string, value: string) => {
          values.set(key, value);
        },
        getValueProtection: () => 'protected',
        getStorageBackend: () => 'protected',
      },
    });
    container.register(TOKENS.PERMISSION_PROMPT_SERVICE, { useValue: {} });
    registerBrowserProfileHost(container, logger, () => '');
  });
  afterEach(async () => {
    await host().dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const host = () =>
    container.resolve<BrowserProfileRuntime>(BROWSER_PROFILE_HOST_TOKEN);
  const kindOf = (sessionId: string) =>
    host().guard.sessionKindOf({
      kind: 'session',
      sessionId,
      capability: 'privileged',
    });

  it('binds the admin of the same runtime, and starts disabled', async () => {
    const admin = container.resolve<IBrowserProfileAdmin>(
      BROWSER_PROFILE_ADMIN_TOKEN,
    );
    expect(admin).toBe(host().admin);
    await startBrowserProfileHost(container);
    const { state } = await admin.getState();
    expect(state).toMatchObject({
      effective: { enabled: false },
      canConfirm: true,
      auditLogDir: path.join(dir, 'logs'),
    });
    expect(host().hasLiveBrowser()).toBe(false);
  });

  it('reads and writes the real settings file', async () => {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      '{"browser":{"realProfile":{"enabled":true}}}',
    );
    const admin = host().admin;
    expect((await admin.getState()).state?.policy.enabled).toBe(true);
    expect((await admin.revoke()).success).toBe(true);
    expect(manager.readFileImage()['browser.realProfile.enabled']).toBe(false);
  });

  it('does not call a session a main session without the registry', () => {
    expect(() => kindOf('s1')).toThrow(/not available/);
  });

  it('asks the registry of the app for child sessions', () => {
    container.register(SessionChildRegistry, {
      useValue: {
        isChild: (id: string) => id === 'child',
      } as unknown as SessionChildRegistry,
    });
    expect(kindOf('child')).toBe('child');
    expect(kindOf('s1')).toBe('main');
  });

  it('counts a restored limited child as a child with an empty registry', () => {
    container.register(SessionChildRegistry, {
      useValue: { isChild: () => false } as unknown as SessionChildRegistry,
    });
    container.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, {
      useValue: { isChildSession: (id: string) => id === 'restored' },
    });
    expect(kindOf('restored')).toBe('child');
    expect(kindOf('s1')).toBe('main');
  });

  it('does nothing in a host without real profiles', async () => {
    await expect(
      startBrowserProfileHost(root.createChildContainer()),
    ).resolves.toBeUndefined();
  });

  it('is bound in phase 3 and started by the heavy boot', () => {
    const source = (file: string) =>
      fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    expect(source('di/phase-3-storage.ts')).toContain(
      'registerBrowserProfileHost(container, logger, recordingDir)',
    );
    expect(source('activation/boot-heavy-services.ts')).toContain(
      'await startBrowserProfileHost(container)',
    );
  });
});
