import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Configuration } from 'app-builder-lib';
import { parse } from 'yaml';
import { buildSandboxFlags } from '@ptah-extension/vscode-lm-tools';

const { validateConfiguration } =
  require('app-builder-lib/out/util/config/config') as {
    validateConfiguration: (
      config: Configuration,
      logger: { isEnabled: boolean },
    ) => Promise<void>;
  };

const fetcher = require('../../scripts/fetch-sandbox-runtime.js') as {
  assertSha256Match: (actual: string, expected: string, label?: string) => void;
  computeFileSha256: (filePath: string) => string;
  defaultTarget: (platform?: NodeJS.Platform, arch?: string) => string;
  extractArchiveEntries: (
    archivePath: string,
    extractDir: string,
    layout: {
      binaryEntry: string;
      licenseEntry: string;
      outputBinaryName: string;
    },
    tarExe: string,
  ) => { extractedBinary: string; extractedLicense: string };
  getArchiveLayout: (
    target: string,
    file: string,
  ) => {
    binaryEntry: string;
    licenseEntry: string;
    outputBinaryName: string;
  };
  loadManifest: () => {
    version: string;
    targets: Record<string, { file: string; url: string; sha256: string }>;
  };
  parseTargetArg: (argv?: string[]) => string | null;
  resolveTarExecutable: (
    platform?: NodeJS.Platform,
    environment?: NodeJS.ProcessEnv,
  ) => string;
  resolveTarget: (options?: {
    argv?: string[];
    platform?: NodeJS.Platform;
    arch?: string;
    manifest?: {
      version: string;
      targets: Record<string, { file: string; url: string; sha256: string }>;
    };
  }) => {
    target: string;
    version: string;
    spec: { file: string; url: string; sha256: string };
  };
  verifyFileSha256: (
    filePath: string,
    expectedSha256: string,
    label?: string,
  ) => string;
};

const verifier = require('../../scripts/verify-packed-sandbox-runtime.js') as {
  PROBE_FLAGS: string[];
  PROBE_SCRIPT: string;
  buildMinimalEnv: (platform?: NodeJS.Platform) => Record<string, string>;
  evaluateProbeOutcome: (
    out: Record<string, unknown>,
    expectedVersion: string,
  ) => string[];
  parseCodesignOutput: (output: string) => {
    authority: string | null;
    teamIdentifier: string | null;
    isAdhoc: boolean;
  };
  parsePackedDirArg: (argv?: string[]) => string | null;
  parseReleaseDirArg: (argv?: string[]) => string | null;
  findPackedSandboxBinaries: (
    releaseDir?: string,
    platform?: NodeJS.Platform,
  ) => string[];
  resolveSandboxRuntimeBinary: (
    packedAppDir: string,
    platform?: NodeJS.Platform,
  ) => string;
  verifyMacCodesign: (
    binaryPath: string,
    options?: {
      platform?: NodeJS.Platform;
      spawnSyncImpl?: (
        file: string,
        args: string[],
        opts: unknown,
      ) => {
        status: number | null;
        stdout?: string;
        stderr?: string;
        error?: Error;
      };
    },
  ) => { skipped: boolean; reason?: string; authority?: string };
};

const APP_DIR = join(__dirname, '..', '..');
const REPO_ROOT = join(APP_DIR, '..', '..');

describe('sandbox runtime packaging', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'ptah-sandbox-pkg-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('pins Node 26.15.1 across win-x64, darwin-arm64, and linux-x64', () => {
    const manifest = fetcher.loadManifest();
    expect(manifest.version).toBe('26.15.1');
    expect(Object.keys(manifest.targets).sort()).toEqual([
      'darwin-arm64',
      'linux-x64',
      'win-x64',
    ]);
    for (const entry of Object.values(manifest.targets)) {
      expect(entry.url).toBe(`https://nodejs.org/dist/v26.15.1/${entry.file}`);
      expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('picks target from CLI args or platform/arch and rejects unknown targets', () => {
    expect(fetcher.parseTargetArg(['--target', 'linux-x64'])).toBe('linux-x64');
    expect(fetcher.parseTargetArg(['--target=darwin-arm64'])).toBe(
      'darwin-arm64',
    );
    expect(fetcher.parseTargetArg([])).toBeNull();
    expect(() => fetcher.parseTargetArg(['--target'])).toThrow('--target');

    expect(fetcher.defaultTarget('win32', 'x64')).toBe('win-x64');
    expect(fetcher.defaultTarget('darwin', 'arm64')).toBe('darwin-arm64');
    expect(fetcher.defaultTarget('linux', 'x64')).toBe('linux-x64');

    expect(
      fetcher.resolveTarget({ argv: [], platform: 'win32', arch: 'x64' })
        .target,
    ).toBe('win-x64');
    expect(
      fetcher.resolveTarget({
        argv: ['--target', 'darwin-arm64'],
        platform: 'linux',
        arch: 'x64',
      }).target,
    ).toBe('darwin-arm64');
    expect(() =>
      fetcher.resolveTarget({
        argv: ['--target', 'freebsd-x64'],
        platform: 'linux',
        arch: 'x64',
      }),
    ).toThrow('Unsupported sandbox runtime target');
  });

  it('verifies SHA-256 digests and fails clearly on mismatch', () => {
    const filePath = join(tmpDir, 'sample.bin');
    writeFileSync(filePath, 'ptah-sandbox-runtime');
    const actual = fetcher.computeFileSha256(filePath);
    expect(fetcher.verifyFileSha256(filePath, actual.toUpperCase())).toBe(
      actual,
    );
    expect(() =>
      fetcher.verifyFileSha256(filePath, '0'.repeat(64), 'sample.bin'),
    ).toThrow('SHA-256 mismatch for sample.bin');
  });

  it('maps archive layouts and extracts only node and LICENSE', () => {
    expect(
      fetcher.getArchiveLayout('win-x64', 'node-v26.15.1-win-x64.zip'),
    ).toEqual({
      binaryEntry: 'node-v26.15.1-win-x64/node.exe',
      licenseEntry: 'node-v26.15.1-win-x64/LICENSE',
      outputBinaryName: 'node.exe',
    });
    expect(
      fetcher.getArchiveLayout('linux-x64', 'node-v26.15.1-linux-x64.tar.xz'),
    ).toEqual({
      binaryEntry: 'node-v26.15.1-linux-x64/bin/node',
      licenseEntry: 'node-v26.15.1-linux-x64/LICENSE',
      outputBinaryName: 'node',
    });

    if (process.platform !== 'win32') {
      const stageDir = join(tmpDir, 'stage');
      const rootEntry = 'node-v26.15.1-linux-x64';
      mkdirSync(join(stageDir, rootEntry, 'bin'), { recursive: true });
      mkdirSync(join(stageDir, rootEntry, 'lib'), { recursive: true });
      writeFileSync(join(stageDir, rootEntry, 'bin', 'node'), '#!/bin/sh\n');
      writeFileSync(join(stageDir, rootEntry, 'LICENSE'), 'MIT\n');
      writeFileSync(join(stageDir, rootEntry, 'lib', 'extra.js'), 'ignored\n');
      chmodSync(join(stageDir, rootEntry, 'bin', 'node'), 0o755);

      const archivePath = join(tmpDir, 'sample.tar.gz');
      execFileSync('tar', ['-czf', archivePath, '-C', stageDir, rootEntry]);

      const extractDir = join(tmpDir, 'extract');
      const layout = fetcher.getArchiveLayout(
        'linux-x64',
        'node-v26.15.1-linux-x64.tar.gz',
      );
      const { extractedBinary, extractedLicense } =
        fetcher.extractArchiveEntries(archivePath, extractDir, layout, 'tar');
      expect(readFileSync(extractedBinary, 'utf8')).toBe('#!/bin/sh\n');
      expect(readFileSync(extractedLicense, 'utf8')).toBe('MIT\n');
      expect(() =>
        readFileSync(join(extractDir, rootEntry, 'lib', 'extra.js'), 'utf8'),
      ).toThrow();
    }
  });

  it('finds bundled runtime binaries in paths with spaces and non-ASCII characters', () => {
    const linuxApp = join(tmpDir, 'ptah packed ü 日本語', 'linux-unpacked');
    const linuxBin = join(linuxApp, 'resources', 'sandbox-runtime', 'node');
    mkdirSync(join(linuxApp, 'resources', 'sandbox-runtime'), {
      recursive: true,
    });
    writeFileSync(linuxBin, 'binary');
    expect(verifier.resolveSandboxRuntimeBinary(linuxApp, 'linux')).toBe(
      linuxBin,
    );

    const macApp = join(tmpDir, 'ptah packed ü', 'Ptah.app');
    const macBin = join(
      macApp,
      'Contents',
      'Resources',
      'sandbox-runtime',
      'node',
    );
    mkdirSync(join(macApp, 'Contents', 'Resources', 'sandbox-runtime'), {
      recursive: true,
    });
    writeFileSync(macBin, 'binary');
    expect(verifier.resolveSandboxRuntimeBinary(macApp, 'darwin')).toBe(macBin);

    const winApp = join(tmpDir, 'ptah packed ü', 'win-unpacked');
    const winBin = join(winApp, 'resources', 'sandbox-runtime', 'node.exe');
    mkdirSync(join(winApp, 'resources', 'sandbox-runtime'), {
      recursive: true,
    });
    writeFileSync(winBin, 'binary');
    expect(verifier.resolveSandboxRuntimeBinary(winApp, 'win32')).toBe(winBin);
  });

  it('evaluates permission-model probe outcomes strictly', () => {
    const passing = {
      version: 'v26.15.1',
      tcpConnect: 'ERR_ACCESS_DENIED',
      udpSend: 'ERR_ACCESS_DENIED',
      dnsLookup: 'ERR_ACCESS_DENIED',
      unixConnect: 'ERR_ACCESS_DENIED',
      netListen: 'ERR_ACCESS_DENIED',
      fetch: 'ERR_ACCESS_DENIED',
      fsRead: 'ERR_ACCESS_DENIED',
      fsWrite: 'ERR_ACCESS_DENIED',
      workerChecks: {
        netListen: 'ERR_ACCESS_DENIED',
        fsWrite: 'ERR_ACCESS_DENIED',
      },
      childSpawn: 'ERR_ACCESS_DENIED',
      nativeAddon: 'ERR_DLOPEN_DISABLED',
      worker: 7,
    };
    expect(verifier.evaluateProbeOutcome(passing, 'v26.15.1')).toEqual([]);

    const failing = { ...passing, fetch: 'ALLOWED', nativeAddon: 'ALLOWED' };
    expect(verifier.evaluateProbeOutcome(failing, 'v26.15.1')).toEqual([
      'fetch expected ERR_ACCESS_DENIED, got ALLOWED',
      'nativeAddon expected ERR_DLOPEN_DISABLED or ERR_ACCESS_DENIED, got ALLOWED',
    ]);
  });

  it('rejects a worker that can listen or write', () => {
    const base = {
      version: 'v26.15.1',
      tcpConnect: 'ERR_ACCESS_DENIED',
      udpSend: 'ERR_ACCESS_DENIED',
      dnsLookup: 'ERR_ACCESS_DENIED',
      unixConnect: 'ERR_ACCESS_DENIED',
      netListen: 'ERR_ACCESS_DENIED',
      fetch: 'ERR_ACCESS_DENIED',
      fsRead: 'ERR_ACCESS_DENIED',
      fsWrite: 'ERR_ACCESS_DENIED',
      childSpawn: 'ERR_ACCESS_DENIED',
      nativeAddon: 'ERR_DLOPEN_DISABLED',
      worker: 7,
    };
    expect(
      verifier.evaluateProbeOutcome(
        { ...base, workerChecks: { netListen: 'ALLOWED', fsWrite: 'ALLOWED' } },
        'v26.15.1',
      ),
    ).toEqual([
      'worker netListen expected ERR_ACCESS_DENIED, got ALLOWED',
      'worker fsWrite expected ERR_ACCESS_DENIED, got ALLOWED',
    ]);
  });

  describe('the probe script with a real process', () => {
    const supportsPermission = (() => {
      const [major, minor] = process.versions.node.split('.').map(Number);
      return major > 23 || (major === 23 && minor >= 5);
    })();
    const run = (flags: string[]) => {
      const startedAt = Date.now();
      const result = spawnSync(
        process.execPath,
        [...flags, '-e', verifier.PROBE_SCRIPT],
        {
          env: verifier.buildMinimalEnv(),
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
        },
      );
      const lastLine = (result.stdout || '').trim().split('\n').pop() ?? '';
      return {
        out: JSON.parse(lastLine) as {
          worker?: unknown;
          workerChecks: { netListen: string; fsWrite: string };
        },
        ms: Date.now() - startedAt,
      };
    };

    (supportsPermission ? it : it.skip)(
      'gives a worker start error its own code, and the check fails',
      () => {
        // Without the worker permission, the worker cannot start at all.
        const flags = verifier.PROBE_FLAGS.filter(
          (f) => f !== '--allow-worker',
        );
        const { out } = run(flags);
        expect(out.workerChecks.netListen).toMatch(/^WORKER_START_ERROR:/);
        expect(out.workerChecks.fsWrite).toMatch(/^WORKER_START_ERROR:/);
        const failures = verifier.evaluateProbeOutcome(
          { ...out, worker: 7 },
          process.version,
        );
        expect(failures.join('\n')).toContain('worker netListen expected');
        expect(failures.join('\n')).toContain('worker fsWrite expected');
      },
      60_000,
    );

    (supportsPermission ? it : it.skip)(
      'ends at once when the worker answers, without the 5 s timer',
      () => {
        const { out, ms } = run(verifier.PROBE_FLAGS);
        // The worker started and answered; a fast end for another reason fails.
        expect(out.worker).toBe(7);
        expect(out.workerChecks.fsWrite).toBe('ERR_ACCESS_DENIED');
        expect(ms).toBeLessThan(4_000);
      },
      60_000,
    );
  });

  it('reads only the release folder it is given, and fails when it is missing', () => {
    const platform = process.platform;
    const appFolder =
      platform === 'win32'
        ? 'win-unpacked'
        : platform === 'darwin'
          ? join('mac-arm64', 'Ptah.app')
          : 'linux-unpacked';
    const binName = platform === 'win32' ? 'node.exe' : 'node';
    const sandboxDir = (release: string) =>
      platform === 'darwin'
        ? join(release, appFolder, 'Contents', 'Resources', 'sandbox-runtime')
        : join(release, appFolder, 'resources', 'sandbox-runtime');
    const standard = join(tmpDir, 'release');
    const local = join(standard, 'local-production');
    for (const release of [standard, local]) {
      mkdirSync(sandboxDir(release), { recursive: true });
      writeFileSync(join(sandboxDir(release), binName), 'x');
    }
    // The local-production folder holds one package; the standard folder is stale.
    const fromLocal = verifier.findPackedSandboxBinaries(local, platform);
    expect(fromLocal).toHaveLength(1);
    expect(fromLocal[0].startsWith(local)).toBe(true);
    const fromStandard = verifier.findPackedSandboxBinaries(standard, platform);
    expect(fromStandard).toHaveLength(1);
    expect(fromStandard[0].startsWith(local)).toBe(false);
    expect(() =>
      verifier.findPackedSandboxBinaries(join(tmpDir, 'missing'), platform),
    ).toThrow('Release folder not found');
  });

  it('reads the release folder argument', () => {
    expect(verifier.parseReleaseDirArg(['--release-dir', 'a/b'])).toBe('a/b');
    expect(verifier.parseReleaseDirArg(['--release-dir=a/b'])).toBe('a/b');
    expect(verifier.parseReleaseDirArg([])).toBeNull();
    expect(() => verifier.parseReleaseDirArg(['--release-dir'])).toThrow(
      '--release-dir requires a path',
    );
    expect(
      verifier.parsePackedDirArg(['--release-dir', 'a/b', 'app-dir']),
    ).toBe('app-dir');
  });

  it('starts the runtime with the flags of the execution process', () => {
    expect(verifier.PROBE_FLAGS).toEqual(buildSandboxFlags());
  });

  it('fetches and verifies the runtime in both local package targets, in order', () => {
    const project = JSON.parse(
      readFileSync(join(APP_DIR, 'project.json'), 'utf8'),
    ) as {
      targets: Record<string, { options: { commands: string[] } }>;
    };
    for (const name of ['package', 'package-local-production']) {
      const commands = project.targets[name].options.commands;
      const fetchAt = commands.findIndex((c) =>
        c.includes('fetch-sandbox-runtime.js'),
      );
      const buildAt = commands.findIndex(
        (c) =>
          c.includes('electron-builder') ||
          c.includes('package-local-production.js'),
      );
      const verifyAt = commands.findIndex((c) =>
        c.includes('verify-packed-sandbox-runtime.js'),
      );
      expect(fetchAt).toBeGreaterThanOrEqual(0);
      expect(fetchAt).toBeLessThan(buildAt);
      expect(verifyAt).toBeGreaterThan(buildAt);
    }
  });

  it('handles macOS codesign checks for non-darwin, unsigned apps, and signed apps', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(
        verifier.verifyMacCodesign(
          '/app/Ptah.app/Contents/Resources/sandbox-runtime/node',
          {
            platform: 'linux',
          },
        ),
      ).toEqual({ skipped: true, reason: 'non-darwin (linux)' });

      const binPath = '/tmp/Ptah.app/Contents/Resources/sandbox-runtime/node';
      expect(
        verifier.verifyMacCodesign(binPath, {
          platform: 'darwin',
          spawnSyncImpl: () => ({
            status: 1,
            stderr: 'code object is not signed at all',
          }),
        }),
      ).toEqual({ skipped: true, reason: 'unsigned-app' });

      expect(() =>
        verifier.verifyMacCodesign(binPath, {
          platform: 'darwin',
          spawnSyncImpl: () => ({
            status: null,
            error: new Error('spawn failed'),
          }),
        }),
      ).toThrow();

      const signedSpawn = jest
        .fn()
        .mockReturnValueOnce({
          status: 0,
          stderr:
            'Authority=Developer ID Application: Ptah\nTeamIdentifier=TEAM123\n',
        })
        .mockReturnValueOnce({
          status: 0,
          stderr:
            'Authority=Developer ID Application: Ptah\nTeamIdentifier=TEAM123\n',
        })
        .mockReturnValueOnce({ status: 0, stdout: '', stderr: '' });
      expect(
        verifier.verifyMacCodesign(binPath, {
          platform: 'darwin',
          spawnSyncImpl: signedSpawn,
        }),
      ).toEqual({
        skipped: false,
        authority: 'Developer ID Application: Ptah',
      });

      const mismatchedSpawn = jest
        .fn()
        .mockReturnValueOnce({
          status: 0,
          stderr:
            'Authority=Developer ID Application: Ptah\nTeamIdentifier=TEAM123\n',
        })
        .mockReturnValueOnce({
          status: 0,
          stderr: 'Signature=adhoc\n',
        });
      expect(() =>
        verifier.verifyMacCodesign(binPath, {
          platform: 'darwin',
          spawnSyncImpl: mismatchedSpawn,
        }),
      ).toThrow('not signed with a signing authority');
    } finally {
      log.mockRestore();
    }
  });

  it('configures per-platform extraResources in electron-builder.yml and passes schema validation', async () => {
    const config = parse(
      readFileSync(join(APP_DIR, 'electron-builder.yml'), 'utf8'),
    ) as Configuration & {
      mac?: { extraResources?: Array<{ from: string; to: string }> };
      win?: { extraResources?: Array<{ from: string; to: string }> };
      linux?: { extraResources?: Array<{ from: string; to: string }> };
    };
    await expect(
      validateConfiguration(config, { isEnabled: false }),
    ).resolves.toBeUndefined();

    expect(config.mac?.extraResources).toContainEqual({
      from: '../../../apps/ptah-electron/resources/sandbox-runtime/darwin-arm64',
      to: 'sandbox-runtime',
    });
    expect(config.win?.extraResources).toContainEqual({
      from: '../../../apps/ptah-electron/resources/sandbox-runtime/win-x64',
      to: 'sandbox-runtime',
    });
    expect(config.linux?.extraResources).toContainEqual({
      from: '../../../apps/ptah-electron/resources/sandbox-runtime/linux-x64',
      to: 'sandbox-runtime',
      filter: ['node', 'LICENSE'],
    });
  });

  it('wires fetch and verify steps into publish-electron.yml for all matrix platforms', () => {
    const workflow = parse(
      readFileSync(
        join(REPO_ROOT, '.github', 'workflows', 'publish-electron.yml'),
        'utf8',
      ),
    ) as {
      jobs: {
        build: {
          strategy: {
            matrix: {
              include: Array<{ os: string; 'sandbox-runtime-target'?: string }>;
            };
          };
          steps: Array<{ name?: string; run?: string; if?: string }>;
        };
      };
    };

    const matrixTargets = workflow.jobs.build.strategy.matrix.include.map(
      (row) => [row.os, row['sandbox-runtime-target']],
    );
    expect(matrixTargets).toEqual([
      ['windows-latest', 'win-x64'],
      ['macos-latest', 'darwin-arm64'],
      ['ubuntu-latest', 'linux-x64'],
    ]);

    const stepNames = workflow.jobs.build.steps.map((s) => s.name);
    const fetchIdx = stepNames.indexOf('Fetch sandbox Node runtime (pre-pack)');
    const pkgUnixIdx = stepNames.indexOf('Package for platform');
    const pkgWinIdx = stepNames.indexOf(
      'Package Windows (win-unpacked only, no installer)',
    );
    expect(fetchIdx).toBeGreaterThan(-1);
    expect(fetchIdx).toBeLessThan(pkgUnixIdx);
    expect(fetchIdx).toBeLessThan(pkgWinIdx);

    const runAsNodeUnixIdx = stepNames.indexOf(
      'Verify packed run-as-node start (macOS/Linux)',
    );
    const sandboxUnixIdx = stepNames.indexOf(
      'Verify packed sandbox Node runtime (macOS/Linux)',
    );
    expect(sandboxUnixIdx).toBe(runAsNodeUnixIdx + 1);

    const runAsNodeWinIdx = stepNames.indexOf(
      'Verify packed run-as-node start (win-unpacked)',
    );
    const sandboxWinIdx = stepNames.indexOf(
      'Verify packed sandbox Node runtime (win-unpacked)',
    );
    expect(sandboxWinIdx).toBe(runAsNodeWinIdx + 1);
  });
});
