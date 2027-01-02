import 'reflect-metadata';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
  type IWindowsJobAssigner,
} from '@ptah-extension/platform-core';
import { NativeWindowsJobAssigner } from '@ptah-extension/windows-job-native';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  registerCliSdkServices,
  resolveCliWindowsJobBinaryPath,
} from './cli-sdk-services';

it('wires the CLI SDK spawner with a native job assigner, binary and live setting', () => {
  const appPath = mkdtempSync(join(tmpdir(), 'ptah-cli-jobs-'));
  const binaryPath = join(appPath, 'windows-job', 'windows_job.node');
  mkdirSync(join(appPath, 'windows-job'));
  writeFileSync(binaryPath, 'fixture only; must not load during registration');
  const c = rootContainer.createChildContainer();
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
  c.register(TOKENS.LOGGER, { useValue: logger });
  const getConfiguration = jest.fn().mockReturnValue(false);
  const workspace = { getConfiguration } as unknown as IWorkspaceProvider;
  const spawner = {
    configureWindowsJobs: jest.fn<
      void,
      [IWindowsJobAssigner, string, () => boolean]
    >(),
  };
  const resolve = c.resolve.bind(c);
  jest
    .spyOn(c, 'resolve')
    .mockImplementation((token) =>
      token === SDK_TOKENS.SDK_CONFIG_WATCHER ||
      token === SDK_TOKENS.SDK_PTAH_UI_FEEDBACK_REMINDER
        ? ({} as never)
        : typeof token === 'function' &&
            token.name === 'OffThreadProcessSpawner'
          ? (spawner as never)
          : resolve(token),
    );
  try {
    registerCliSdkServices(c, logger, appPath, workspace);
    expect(c.resolve(SDK_TOKENS.SDK_PROCESS_SPAWNER)).toBe(spawner);
    expect(spawner.configureWindowsJobs).toHaveBeenCalledWith(
      expect.any(NativeWindowsJobAssigner),
      binaryPath,
      expect.any(Function),
    );
    const [assigner, , setting] = spawner.configureWindowsJobs.mock.calls[0];
    expect(c.resolve(PLATFORM_TOKENS.WINDOWS_JOB_ASSIGNER)).toBe(assigner);
    expect(setting()).toBe(false);
    getConfiguration.mockReturnValue(true);
    expect(setting()).toBe(true);
    expect(getConfiguration).toHaveBeenLastCalledWith(
      'ptah',
      'agentOrchestration.windowsJobs',
    );
    expect(c.resolve(SDK_TOKENS.SDK_PROCESS_SPAWNER)).toBe(spawner);
    expect(spawner.configureWindowsJobs).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(appPath, { recursive: true, force: true });
  }
});

describe('CLI Windows job binary path', () => {
  const bundle = resolve('/repo/dist/apps/ptah-cli');
  const source = resolve('/repo/libs/backend/cli-engine/src/lib');
  const native = resolve(
    '/repo/libs/backend/windows-job-native/build/Release/windows_job.node',
  );

  it('finds the repository native build from a CLI bundle', () => {
    expect(resolveCliWindowsJobBinaryPath(bundle, bundle, () => false)).toBe(
      native,
    );
  });

  it('finds the repository native build during source execution', () => {
    expect(
      resolveCliWindowsJobBinaryPath(source, source, (file) => file === native),
    ).toBe(native);
  });

  it('finds the extra resource beside app.asar in a packaged desktop install', () => {
    const asar = resolve('/install/resources/app.asar');
    const packed = join(
      resolve('/install/resources'),
      'windows-job',
      'windows_job.node',
    );
    expect(
      resolveCliWindowsJobBinaryPath(
        asar,
        asar,
        (file) => file === packed,
        undefined,
      ),
    ).toBe(packed);
  });

  it('finds the extra resource under the Electron resources path', () => {
    const resources = resolve('/install/resources');
    const packed = join(resources, 'windows-job', 'windows_job.node');
    expect(
      resolveCliWindowsJobBinaryPath(
        bundle,
        bundle,
        (file) => file === packed,
        resources,
      ),
    ).toBe(packed);
  });

  it('does not look beside appPath when it is not an archive', () => {
    const sibling = join(
      resolve('/repo/dist/apps'),
      'windows-job',
      'windows_job.node',
    );
    expect(
      resolveCliWindowsJobBinaryPath(
        bundle,
        bundle,
        (file) => file === sibling,
        undefined,
      ),
    ).toBe(native);
  });

  it('prefers the packaged binary over a repository build', () => {
    expect(resolveCliWindowsJobBinaryPath(bundle, source, () => true)).toBe(
      join(bundle, 'windows-job', 'windows_job.node'),
    );
  });
});
