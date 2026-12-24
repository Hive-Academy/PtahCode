import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { configureSandboxRuntime } from '@ptah-extension/vscode-lm-tools';

import {
  configureHostScriptRuntime,
  findHostScriptRuntime,
} from './script-runtime';

jest.mock('@ptah-extension/vscode-lm-tools', () => ({
  configureSandboxRuntime: jest.fn(),
}));

const configure = configureSandboxRuntime as jest.MockedFunction<
  typeof configureSandboxRuntime
>;

describe('findHostScriptRuntime', () => {
  const resources = join('/opt', 'ptah', 'resources');
  const entry = join(resources, 'app.asar', 'worker-host.mjs');

  it('finds the runtime from process.resourcesPath', () => {
    expect(
      findHostScriptRuntime({
        resourcesPath: resources,
        entry: '/elsewhere/main.js',
        platform: 'linux',
        exists: () => true,
      }),
    ).toEqual({
      bundledPath: join(resources, 'sandbox-runtime', 'node'),
      packaged: true,
    });
  });

  it('finds the runtime from the worker bundle when resourcesPath is not set', () => {
    expect(
      findHostScriptRuntime({
        resourcesPath: undefined,
        entry,
        platform: 'linux',
        exists: (path) => path === join(resources, 'sandbox-runtime', 'node'),
      }),
    ).toEqual({
      bundledPath: join(resources, 'sandbox-runtime', 'node'),
      packaged: true,
    });
  });

  it('reports a packaged run without the file', () => {
    expect(
      findHostScriptRuntime({
        resourcesPath: undefined,
        entry,
        platform: 'linux',
        exists: () => false,
      }),
    ).toEqual({ packaged: true });
  });

  it('reports a run from a checkout as not packaged', () => {
    expect(
      findHostScriptRuntime({
        resourcesPath: undefined,
        entry: join('/work', 'dist', 'cli.js'),
        platform: 'linux',
        exists: () => true,
      }),
    ).toEqual({ packaged: false });
  });

  it('uses node.exe on Windows', () => {
    expect(
      findHostScriptRuntime({
        resourcesPath: resources,
        platform: 'win32',
        exists: () => true,
      }).bundledPath,
    ).toBe(join(resources, 'sandbox-runtime', 'node.exe'));
  });

  describe('with real files', () => {
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'ptah-cli-runtime-'));
      mkdirSync(join(root, 'sandbox-runtime'));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('accepts a regular file', () => {
      const file = join(root, 'sandbox-runtime', 'node');
      writeFileSync(file, 'x');
      expect(
        findHostScriptRuntime({ resourcesPath: root, platform: 'linux' })
          .bundledPath,
      ).toBe(file);
    });

    it('rejects a folder', () => {
      mkdirSync(join(root, 'sandbox-runtime', 'node'));
      expect(
        findHostScriptRuntime({ resourcesPath: root, platform: 'linux' })
          .bundledPath,
      ).toBeUndefined();
    });

    it('rejects a symbolic link', () => {
      const target = join(root, 'target');
      writeFileSync(target, 'x');
      try {
        symlinkSync(target, join(root, 'sandbox-runtime', 'node'));
      } catch {
        return; // this host does not allow a link
      }
      expect(
        findHostScriptRuntime({ resourcesPath: root, platform: 'linux' })
          .bundledPath,
      ).toBeUndefined();
    });
  });
});

describe('configureHostScriptRuntime', () => {
  const resources = join('/opt', 'ptah', 'resources');
  const entry = join(resources, 'app.asar', 'worker-host.mjs');
  beforeEach(() => configure.mockClear());

  it('passes the bundled path and a warning callback to the engine', () => {
    const warn = jest.fn();
    configureHostScriptRuntime(warn, {
      resourcesPath: undefined,
      entry,
      platform: 'linux',
      exists: () => true,
    });
    expect(configure).toHaveBeenCalledTimes(1);
    const config = configure.mock.calls[0][0];
    expect(config.bundledPath).toBe(join(resources, 'sandbox-runtime', 'node'));
    config.warn?.('later');
    expect(warn).toHaveBeenCalledWith('later');
  });

  it('warns once and keeps the host runtime when a packaged run has no file', () => {
    const warn = jest.fn();
    configureHostScriptRuntime(warn, {
      resourcesPath: undefined,
      entry,
      platform: 'linux',
      exists: () => false,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('missing');
    expect(configure).not.toHaveBeenCalled();
  });

  it('stays silent for a run from a checkout', () => {
    const warn = jest.fn();
    configureHostScriptRuntime(warn, {
      resourcesPath: undefined,
      entry: join('/work', 'cli.js'),
      platform: 'linux',
      exists: () => false,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(configure).not.toHaveBeenCalled();
  });
});
