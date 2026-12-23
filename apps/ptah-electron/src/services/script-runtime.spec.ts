import { join } from 'node:path';

import { resolveBundledScriptRuntime } from './script-runtime';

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
