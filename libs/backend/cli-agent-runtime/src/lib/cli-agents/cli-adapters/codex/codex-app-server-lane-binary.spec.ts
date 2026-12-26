import {
  CodexSelectionSnapshot,
  type CodexExecutableProbes,
} from '@ptah-extension/codex-runtime';
import { NativeCodexLaneBinaryProbe } from './codex-app-server-lane-binary';

describe('NativeCodexLaneBinaryProbe', () => {
  const installed =
    process.platform === 'win32' ? 'C:\\codex.exe' : '/usr/bin/codex';
  const bundled =
    process.platform === 'win32' ? 'C:\\bundle\\codex.exe' : '/bundle/codex';
  const probes = (installedVersion: string): CodexExecutableProbes => ({
    installedCandidates: async () => [installed],
    bundledCandidate: async () => bundled,
    canonicalNativePath: async (candidate) => candidate,
    readVersion: async (candidate) =>
      candidate === installed
        ? `codex-cli ${installedVersion}`
        : 'codex-cli 0.165.0',
  });

  it('prefers a supported installed executable', async () => {
    const probe = new NativeCodexLaneBinaryProbe(
      new CodexSelectionSnapshot(probes('0.170.0')),
    );
    await expect(probe.resolve()).resolves.toMatchObject({
      path: installed,
      version: '0.170.0',
      source: 'installed',
    });
  });

  it('selects the bundle when installed Codex is below the minimum', async () => {
    const probe = new NativeCodexLaneBinaryProbe(
      new CodexSelectionSnapshot(probes('0.160.0')),
    );
    await expect(probe.resolve()).resolves.toMatchObject({
      path: bundled,
      version: '0.165.0',
      source: 'bundled',
    });
  });

  it('follows a Codex update that moves the executable', async () => {
    const updated = `${installed}-0.180.0`;
    let current = installed;
    const probe = new NativeCodexLaneBinaryProbe(
      new CodexSelectionSnapshot({
        ...probes('0.179.0'),
        installedCandidates: async () => [current],
        readVersion: async (candidate) =>
          candidate === updated ? 'codex-cli 0.180.0' : 'codex-cli 0.179.0',
      }),
    );
    await expect(probe.resolve()).resolves.toMatchObject({ path: installed });
    current = updated;
    await expect(probe.resolve()).resolves.toMatchObject({
      path: updated,
      version: '0.180.0',
      source: 'installed',
    });
  });
});
