import type { CliDetectionResult } from '@ptah-extension/shared';
import { CliSignInLauncher, type CliSignInLauncherDeps } from './cli-sign-in-launcher';
import { cliInstallDirectories } from './cli-install-dirs';

function setup(
  opts: { row?: CliDetectionResult; claude?: { path: string } | null } = {},
  overrides: Partial<CliSignInLauncherDeps> = {},
) {
  const cliDetection = {
    getDetection: jest.fn(async () => opts.row),
    refresh: jest.fn(async () => []),
  };
  const claudeDetector = {
    findExecutable: jest.fn(async () => opts.claude ?? null),
    clearCache: jest.fn(),
  };
  const launch = jest.fn(async () => 'launched' as const);
  const spawner = { spawnProcess: jest.fn() };
  const launcher = new CliSignInLauncher({
    spawner,
    detection: { cliDetection, claudeDetector },
    logger: { info: jest.fn(), warn: jest.fn() },
    platform: 'linux',
    homeDir: '/home/me',
    launch,
    ...overrides,
  });
  return { launcher, launch, spawner, cliDetection, claudeDetector };
}

function row(cli: string, extra: Partial<CliDetectionResult> = {}): CliDetectionResult {
  return { cli, installed: true, path: `/home/me/.local/bin/${cli}`, messagingMode: 'none', ...extra } as CliDetectionResult;
}

describe('CliSignInLauncher', () => {
  it('launches the freshly detected absolute path in the home folder', async () => {
    const t = setup({ row: row('antigravity', { path: '/home/me/.local/bin/agy' }) });
    await expect(t.launcher.open('antigravity-cli')).resolves.toEqual({ ok: true });
    expect(t.cliDetection.getDetection).toHaveBeenCalledWith('antigravity', { waitForFresh: true });
    expect(t.launch).toHaveBeenCalledWith(t.spawner, '/home/me/.local/bin/agy', '/home/me', 'linux');
  });

  it('a probe that could not finish is not-installed, not a thrown RPC', async () => {
    const t = setup({ row: row('kimi', { installed: false, probeIncomplete: true }) });
    await expect(t.launcher.open('kimi-cli')).resolves.toEqual({ ok: false, reason: 'not-installed' });
    expect(t.launch).not.toHaveBeenCalled();
  });

  it.each(['win32', 'darwin', 'linux'] as const)('passes the host OS (%s) to the terminal launch', async (platform) => {
    const t = setup({ row: row('kimi') }, { platform });
    await t.launcher.open('kimi-cli');
    expect(t.launch).toHaveBeenCalledWith(t.spawner, '/home/me/.local/bin/kimi', '/home/me', platform);
  });

  it('Claude: uses the Claude Code detector with a cleared cache', async () => {
    const t = setup({ claude: { path: '/home/me/.local/bin/claude' } });
    await expect(t.launcher.open('claude-cli')).resolves.toEqual({ ok: true });
    expect(t.claudeDetector.clearCache).toHaveBeenCalled();
    expect(t.launch).toHaveBeenCalledWith(t.spawner, '/home/me/.local/bin/claude', '/home/me', 'linux');
  });

  it('Claude: a bare command name is resolved on PATH before the launch', async () => {
    const resolveOnPath = jest.fn(async () => '/usr/local/bin/claude-code');
    const t = setup({ claude: { path: 'claude-code' } }, { resolveOnPath });
    await expect(t.launcher.open('claude-cli')).resolves.toEqual({ ok: true });
    expect(resolveOnPath).toHaveBeenCalledWith('claude-code');
    expect(t.launch).toHaveBeenCalledWith(t.spawner, '/usr/local/bin/claude-code', '/home/me', 'linux');
  });

  it('an absolute path is launched as is, without a PATH lookup', async () => {
    const resolveOnPath = jest.fn(async () => 'C:\\elsewhere\\claude.exe');
    const exe = 'C:\\Users\\me\\.local\\bin\\claude.exe';
    const t = setup({ claude: { path: exe } }, { platform: 'win32', resolveOnPath });
    await t.launcher.open('claude-cli');
    expect(resolveOnPath).not.toHaveBeenCalled();
    expect(t.launch).toHaveBeenCalledWith(t.spawner, exe, '/home/me', 'win32');
  });

  it('Codex: the bundled copy is a valid sign-in target', async () => {
    const t = setup({ row: row('codex', { codexSource: 'bundled', path: '/app/codex' }) });
    await expect(t.launcher.open('openai-codex')).resolves.toEqual({ ok: true });
  });

  it('not installed, or no path: not-installed and no launch', async () => {
    const missing = setup({ row: row('kimi', { installed: false }) });
    await expect(missing.launcher.open('kimi-cli')).resolves.toEqual({ ok: false, reason: 'not-installed' });
    const noPath = setup({ row: row('kimi', { path: undefined }) });
    await expect(noPath.launcher.open('kimi-cli')).resolves.toEqual({ ok: false, reason: 'not-installed' });
    expect(missing.launch).not.toHaveBeenCalled();
    expect(noPath.launch).not.toHaveBeenCalled();
  });

  it.each(['no-terminal', 'launch-failed'] as const)('maps %s', async (reason) => {
    const t = setup({ row: row('kimi') }, { launch: jest.fn(async () => reason) });
    await expect(t.launcher.open('kimi-cli')).resolves.toEqual({ ok: false, reason });
  });

  it('a launch that throws is launch-failed', async () => {
    const t = setup({ row: row('kimi') }, {
      launch: jest.fn(async () => {
        throw new Error('Program must be absolute');
      }),
    });
    await expect(t.launcher.open('kimi-cli')).resolves.toEqual({ ok: false, reason: 'launch-failed' });
  });
});

describe('cliInstallDirectories', () => {
  it('resolves every catalog folder once; localAppData only on Windows', () => {
    expect(cliInstallDirectories('linux', {}, '/home/me')).toEqual([
      '/home/me/.local/bin',
      '/home/me/.kimi-code/bin',
    ]);
    expect(
      cliInstallDirectories('win32', { LOCALAPPDATA: 'D:\\Local' }, 'C:\\Users\\me'),
    ).toEqual([
      'C:\\Users\\me\\.local\\bin',
      'D:\\Local\\agy\\bin',
      'D:\\Local\\Microsoft\\WinGet\\Links',
      'C:\\Users\\me\\.kimi-code\\bin',
    ]);
    expect(
      cliInstallDirectories('win32', { LOCALAPPDATA: 'D:\\Local' }, 'C:\\Users\\me', ['copilot-cli']),
    ).toEqual(['C:\\Users\\me\\.local\\bin', 'D:\\Local\\Microsoft\\WinGet\\Links']);
    expect(cliInstallDirectories('win32', {}, 'C:\\Users\\me', ['antigravity-cli'])).toEqual([
      'C:\\Users\\me\\.local\\bin',
      'C:\\Users\\me\\AppData\\Local\\agy\\bin',
    ]);
  });
});
