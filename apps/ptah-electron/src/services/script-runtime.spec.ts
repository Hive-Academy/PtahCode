import { join } from 'node:path';

import {
  configureScriptRuntime,
  resolveBundledScriptRuntime,
} from './script-runtime';
import type { Logger } from '@ptah-extension/vscode-core';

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

describe('configureScriptRuntime', () => {
  const info = process as NodeJS.Process & {
    resourcesPath?: string;
    defaultApp?: boolean;
  };
  const before = { r: info.resourcesPath, d: info.defaultApp };
  afterEach(() => {
    info.resourcesPath = before.r;
    info.defaultApp = before.d;
  });

  it('warns when a packaged app has no bundled runtime', () => {
    info.resourcesPath = join('/nonexistent', 'resources');
    info.defaultApp = false;
    const warn = jest.fn();
    configureScriptRuntime({ warn } as unknown as Logger);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('missing');
  });

  it('stays silent in a development run', () => {
    info.resourcesPath = join('/nonexistent', 'resources');
    info.defaultApp = true;
    const warn = jest.fn();
    configureScriptRuntime({ warn } as unknown as Logger);
    expect(warn).not.toHaveBeenCalled();
  });
});
