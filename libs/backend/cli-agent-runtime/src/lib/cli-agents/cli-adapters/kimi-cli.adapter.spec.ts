/**
 * KimiCliAdapter — detection, the manifest, and the `runSdk` hand-off to the
 * provider-session lane handle with the official `kimi acp` profile.
 */
import { kimiAcpProfile } from '@ptah-extension/acp-runtime';
import { resolveCliLaneDefaultPair } from '@ptah-extension/shared';
import type { ProviderSessionLaneHandleConfig } from './provider-session/provider-session-lane-handle';

const mockResolveCliPath = jest.fn();
const mockProbeCliVersion = jest.fn();
const mockExistsSync = jest.fn();
const mockCreateHandle = jest.fn();

jest.mock('./cli-adapter.utils', () => {
  const actual = jest.requireActual<typeof import('./cli-adapter.utils')>(
    './cli-adapter.utils',
  );
  return {
    ...actual,
    resolveCliPath: (...args: unknown[]) => mockResolveCliPath(...args),
    probeCliVersion: (...args: unknown[]) => mockProbeCliVersion(...args),
  };
});

jest.mock('node:fs', () => ({
  ...jest.requireActual<typeof import('node:fs')>('node:fs'),
  existsSync: (...args: unknown[]) => mockExistsSync(...args),
}));

jest.mock('./provider-session/provider-session-lane-handle', () => {
  const actual = jest.requireActual<
    typeof import('./provider-session/provider-session-lane-handle')
  >('./provider-session/provider-session-lane-handle');
  return {
    ...actual,
    createProviderSessionLaneHandle: (
      config: ProviderSessionLaneHandleConfig,
    ) => mockCreateHandle(config),
  };
});

import { KimiCliAdapter } from './kimi-cli.adapter';

describe('KimiCliAdapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProbeCliVersion.mockResolvedValue('1.2.3');
    mockExistsSync.mockReturnValue(false);
  });

  it('identifies as the Kimi Code lane', () => {
    const adapter = new KimiCliAdapter();
    expect(adapter.name).toBe('kimi');
    expect(adapter.displayName).toBe('Kimi Code');
    expect(adapter.supportsMcp).toBe(true);
  });

  describe('detect', () => {
    it('reports the binary found on PATH', async () => {
      mockResolveCliPath.mockResolvedValue('/usr/local/bin/kimi');

      const result = await new KimiCliAdapter().detect();

      expect(result).toMatchObject({
        cli: 'kimi',
        installed: true,
        path: '/usr/local/bin/kimi',
        version: '1.2.3',
      });
      expect(mockExistsSync).not.toHaveBeenCalled();
    });

    it('falls back to the installer directory when kimi is not on PATH', async () => {
      mockResolveCliPath.mockResolvedValue(undefined);
      mockExistsSync.mockImplementation((candidate: string) =>
        /[\\/]\.kimi-code[\\/]bin[\\/]kimi(\.exe)?$/.test(candidate),
      );

      const result = await new KimiCliAdapter().detect();

      expect(result.installed).toBe(true);
      expect(result.path).toMatch(/[\\/]\.kimi-code[\\/]bin[\\/]kimi(\.exe)?$/);
    });

    it('reports not installed when no binary exists', async () => {
      mockResolveCliPath.mockResolvedValue(undefined);

      const result = await new KimiCliAdapter().detect();

      expect(result).toMatchObject({ cli: 'kimi', installed: false });
      expect(mockProbeCliVersion).not.toHaveBeenCalled();
    });

    it('reports not installed when the PATH lookup throws', async () => {
      mockResolveCliPath.mockRejectedValue(new Error('lookup failed'));

      const result = await new KimiCliAdapter().detect();

      expect(result).toMatchObject({ cli: 'kimi', installed: false });
    });
  });

  describe('capabilities', () => {
    it('declares no usage source and no native permission-bypass flag', () => {
      const manifest = new KimiCliAdapter().capabilities();

      expect(manifest.limitReader).toEqual({ state: 'no-reliable-source' });
      expect(manifest.mcp).toEqual({ state: 'supported' });
      expect(manifest.networkModes.deny.state).toBe('unsupported');
    });

    it('supports plan, auto-edit and yolo through the ACP session mode, not ask', () => {
      const manifest = new KimiCliAdapter().capabilities();

      for (const mode of ['plan', 'auto-edit', 'yolo'] as const) {
        expect(manifest.permissionModes[mode]).toMatchObject({
          state: 'supported',
          networkModes: ['allow'],
        });
      }
      expect(manifest.permissionModes.ask?.state).toBe('unsupported');
    });

    it('resolves a built-in default pair with no saved choice, so the lane can spawn', () => {
      const manifest = new KimiCliAdapter().capabilities();

      const resolved = resolveCliLaneDefaultPair(manifest);

      expect(resolved).not.toHaveProperty('unsupported');
      expect(resolved).toMatchObject({ permission: 'yolo', network: 'allow' });
    });
  });

  describe('runSdk', () => {
    it('hands the Kimi ACP profile, detected binary and MCP options to the lane handle', async () => {
      const handle = { done: Promise.resolve(0) };
      mockCreateHandle.mockReturnValue(handle);
      const options = {
        task: 'hello',
        workingDirectory: process.cwd(),
        binaryPath: '/opt/kimi/bin/kimi',
        mcpPort: 51821,
        mcpToken: 'a'.repeat(43),
      };

      const result = await new KimiCliAdapter().runSdk(options);

      expect(result).toBe(handle);
      expect(mockCreateHandle).toHaveBeenCalledWith(
        expect.objectContaining({
          profile: kimiAcpProfile,
          command: '/opt/kimi/bin/kimi',
          options,
        }),
      );
    });

    it('defaults the command to kimi', async () => {
      mockCreateHandle.mockReturnValue({ done: Promise.resolve(0) });

      await new KimiCliAdapter().runSdk({
        task: 'hello',
        workingDirectory: process.cwd(),
      });

      expect(mockCreateHandle).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'kimi' }),
      );
    });
  });
});
