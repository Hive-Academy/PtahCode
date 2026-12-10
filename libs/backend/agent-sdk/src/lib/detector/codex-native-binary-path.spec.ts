const mockExistsSync = jest.fn();
jest.mock('fs', () => ({
  ...jest.requireActual<typeof import('fs')>('fs'),
  existsSync: (...args: unknown[]) => mockExistsSync(...args),
}));

import { readFileSync } from 'fs';
import path from 'path';
import { resolveCodexNativeBinaryPath } from './codex-native-binary-path';

describe('resolveCodexNativeBinaryPath', () => {
  type ResourcesProcess = NodeJS.Process & { resourcesPath?: string };
  const originalResourcesPath = (process as ResourcesProcess).resourcesPath;
  const platformPackage = process.platform === 'win32'
    ? (process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64')
    : process.platform === 'darwin'
      ? (process.arch === 'arm64' ? 'codex-darwin-arm64' : 'codex-darwin-x64')
      : (process.arch === 'arm64' ? 'codex-linux-arm64' : 'codex-linux-x64');
  const triple = process.platform === 'win32'
    ? (process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc')
    : process.platform === 'darwin'
      ? (process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin')
      : (process.arch === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl');
  const binaryName = process.platform === 'win32' ? 'codex.exe' : 'codex';

  beforeEach(() => {
    jest.clearAllMocks();
    delete (process as ResourcesProcess).resourcesPath;
  });

  afterEach(() => {
    if (originalResourcesPath === undefined) {
      delete (process as ResourcesProcess).resourcesPath;
    } else {
      (process as ResourcesProcess).resourcesPath = originalResourcesPath;
    }
  });

  // Ptah ships no Codex of its own (`.ptah/specs/drop-bundled-codex-sdk/`), so
  // the installed CLI is the only source. This is the `which codex` path: the
  // platform package sits in the node_modules next to the CLI shim. The probe
  // order is deliberately not asserted by index — the earlier
  // `require.resolve` candidates exist only if some other dependency happens to
  // pull the Codex packages in, which differs between a developer's
  // node_modules and CI.
  it('resolves the platform binary next to a detected CLI shim', () => {
    const cliDir = path.join(path.sep, 'npm-prefix', 'bin');
    const detectedCliPath = path.join(
      cliDir,
      process.platform === 'win32' ? 'codex.cmd' : 'codex',
    );
    const expected = path.join(
      cliDir,
      'node_modules',
      '@openai',
      platformPackage,
      'vendor',
      triple,
      'bin',
      binaryName,
    );
    mockExistsSync.mockImplementation(
      (candidate: string) => candidate === expected,
    );

    expect(resolveCodexNativeBinaryPath(detectedCliPath)).toBe(expected);
    expect(mockExistsSync.mock.calls.map(([c]) => c)).toContain(expected);
  });

  it('returns undefined when no candidate exists on disk', () => {
    mockExistsSync.mockReturnValue(false);

    expect(resolveCodexNativeBinaryPath()).toBeUndefined();
    expect(mockExistsSync).toHaveBeenCalled();
  });

  it('resolves only the direct CLI and platform packages', () => {
    const source = readFileSync(
      path.join(__dirname, 'codex-native-binary-path.ts'),
      'utf8',
    );

    expect(source).toContain("require.resolve('@openai/codex/package.json')");
    expect(source).not.toContain('@openai/codex-sdk');
  });
});
