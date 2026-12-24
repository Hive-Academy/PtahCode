import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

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

  it('does not look for a runtime in a development run of electron', () => {
    expect(
      findHostScriptRuntime({
        resourcesPath: resources,
        defaultApp: true,
        platform: 'linux',
        exists: () => true,
      }),
    ).toEqual({ packaged: false });
  });

  it('makes a relative entry path absolute', () => {
    const found = findHostScriptRuntime({
      resourcesPath: undefined,
      entry: join('app.asar', 'worker-host.mjs'),
      platform: 'linux',
      exists: () => true,
    });
    expect(isAbsolute(found.bundledPath ?? '')).toBe(true);
  });

  it('reads process.resourcesPath and process.argv[1] by default', () => {
    const info = process as NodeJS.Process & { resourcesPath?: string };
    const before = { r: info.resourcesPath, a: process.argv[1] };
    try {
      info.resourcesPath = undefined;
      process.argv[1] = entry;
      expect(
        findHostScriptRuntime({ platform: 'linux', exists: () => true }),
      ).toEqual({
        bundledPath: join(resources, 'sandbox-runtime', 'node'),
        packaged: true,
      });
    } finally {
      info.resourcesPath = before.r;
      process.argv[1] = before.a;
    }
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
      let linked = true;
      try {
        symlinkSync(target, join(root, 'sandbox-runtime', 'node'));
      } catch {
        linked = false; // this host does not allow a link
      }
      if (!linked) {
        console.warn('symbolic link test skipped: this host refuses links');
        return;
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
    expect(config.bundledMissing).toBe(false);
    config.warn?.('later');
    expect(warn).toHaveBeenCalledWith('later');
  });

  it('states the missing file to the engine when a packaged run has none', () => {
    const warn = jest.fn();
    configureHostScriptRuntime(warn, {
      resourcesPath: undefined,
      entry,
      platform: 'linux',
      exists: () => false,
    });
    expect(configure).toHaveBeenCalledTimes(1);
    const config = configure.mock.calls[0][0];
    expect(config.bundledPath).toBeUndefined();
    expect(config.bundledMissing).toBe(true);
    config.warn?.('later');
    expect(warn).toHaveBeenCalledWith('later');
    // The engine owns the warning text: this host warns only through it.
    expect(warn).toHaveBeenCalledTimes(1);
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
