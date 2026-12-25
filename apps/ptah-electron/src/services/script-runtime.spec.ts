import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  configureScriptRuntime,
  resolveBundledScriptRuntime,
} from './script-runtime';
import { configureSandboxRuntime } from '@ptah-extension/vscode-lm-tools';
import type { Logger } from '@ptah-extension/vscode-core';

jest.mock('@ptah-extension/vscode-lm-tools', () => ({
  ...jest.requireActual('@ptah-extension/vscode-lm-tools'),
  configureSandboxRuntime: jest.fn(),
}));

const configured = configureSandboxRuntime as jest.MockedFunction<
  typeof configureSandboxRuntime
>;

describe('resolveBundledScriptRuntime', () => {
  const root = join('/opt', 'app', 'resources');

  it('returns the path of node when the file exists', () => {
    expect(resolveBundledScriptRuntime(root, 'linux', () => true)).toBe(
      join(root, 'sandbox-runtime', 'node'),
    );
  });

  it('uses node.exe on Windows', () => {
    expect(resolveBundledScriptRuntime(root, 'win32', () => true)).toBe(
      join(root, 'sandbox-runtime', 'node.exe'),
    );
  });

  it('returns undefined when the file is missing', () => {
    expect(resolveBundledScriptRuntime(root, 'linux', () => false)).toBe(
      undefined,
    );
  });

  it('returns undefined without a resources path', () => {
    expect(resolveBundledScriptRuntime(undefined, 'linux', () => true)).toBe(
      undefined,
    );
  });
});

describe('resolveBundledScriptRuntime (real files)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-script-runtime-'));
    mkdirSync(join(root, 'sandbox-runtime'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('accepts a regular file', () => {
    const file = join(root, 'sandbox-runtime', 'node');
    writeFileSync(file, 'x');
    expect(resolveBundledScriptRuntime(root, 'linux')).toBe(file);
  });

  it('rejects a folder', () => {
    mkdirSync(join(root, 'sandbox-runtime', 'node'));
    expect(resolveBundledScriptRuntime(root, 'linux')).toBeUndefined();
  });

  it('rejects a symbolic link', () => {
    const target = join(root, 'target');
    writeFileSync(target, 'x');
    try {
      symlinkSync(target, join(root, 'sandbox-runtime', 'node'));
    } catch {
      return; // this host does not allow a link
    }
    expect(resolveBundledScriptRuntime(root, 'linux')).toBeUndefined();
  });
});

describe('configureScriptRuntime', () => {
  const info = process as NodeJS.Process & {
    resourcesPath?: string;
    defaultApp?: boolean;
  };
  const before = { r: info.resourcesPath, d: info.defaultApp };
  afterEach(() => {
    configured.mockClear();
    info.resourcesPath = before.r;
    info.defaultApp = before.d;
  });

  it('marks a packaged app without a bundled runtime, and logs nothing itself', () => {
    info.resourcesPath = join('/nonexistent', 'resources');
    info.defaultApp = false;
    const warn = jest.fn();
    configureScriptRuntime({ warn } as unknown as Logger);
    expect(warn).not.toHaveBeenCalled();
    expect(configured).toHaveBeenCalledTimes(1);
    expect(configured.mock.calls[0][0]).toMatchObject({
      bundledPath: undefined,
      bundledMissing: true,
    });
  });

  it('does not mark a development run', () => {
    info.resourcesPath = join('/nonexistent', 'resources');
    info.defaultApp = true;
    const warn = jest.fn();
    configureScriptRuntime({ warn } as unknown as Logger);
    expect(warn).not.toHaveBeenCalled();
    expect(configured.mock.calls[0][0]).toMatchObject({
      bundledMissing: false,
    });
  });

  it('gives the warning of the choice to the logger', () => {
    const warn = jest.fn();
    configureScriptRuntime({ warn } as unknown as Logger);
    configured.mock.calls[0][0].warn?.('one warning');
    expect(warn).toHaveBeenCalledWith('one warning');
  });
});
