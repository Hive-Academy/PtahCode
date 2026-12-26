import { EventEmitter } from 'node:events';
import type { CliDetectionResult, CliInstallState } from '@ptah-extension/shared';
import {
  CLI_INSTALL_FLUSH_MS,
  CLI_INSTALL_TIMEOUT_MS,
  CliInstallRunner,
  type CliInstallRunnerDeps,
} from './cli-install-runner';

class FakeHandle extends EventEmitter {
  readonly stdin = { end: jest.fn() };
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly whenSpawned: Promise<number | null>;
  readonly exitCode = null;
  readonly killed = false;
  readonly pid = 4242;
  constructor(pid: number | null = 4242) {
    super();
    this.whenSpawned = Promise.resolve(pid);
  }
  kill(): boolean {
    return true;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function row(cli: string, extra: Partial<CliDetectionResult> = {}): CliDetectionResult {
  return { cli, installed: true, path: `/home/me/.local/bin/${cli}`, messagingMode: 'none', ...extra } as CliDetectionResult;
}

function setup(overrides: Partial<CliInstallRunnerDeps> = {}, opts: {
  last?: CliDetectionResult | undefined;
  afterRefresh?: CliDetectionResult[];
  claude?: { path: string } | null;
} = {}) {
  const handles: FakeHandle[] = [];
  const spawner = {
    spawnProcess: jest.fn(() => {
      const handle = new FakeHandle();
      handles.push(handle);
      return handle as never;
    }),
  };
  const cliDetection = {
    getDetection: jest.fn(async () => opts.last),
    refresh: jest.fn(async () => opts.afterRefresh ?? []),
  };
  const claudeDetector = {
    findExecutable: jest.fn(async () => opts.claude ?? null),
    clearCache: jest.fn(),
  };
  type KillTree = NonNullable<CliInstallRunnerDeps['killTree']>;
  const killTree = jest.fn<ReturnType<KillTree>, Parameters<KillTree>>(async () => undefined);
  const addPathDirectories = jest.fn(() => true);
  const logger = { info: jest.fn(), warn: jest.fn() };
  const runner = new CliInstallRunner({
    spawner,
    detection: { cliDetection, claudeDetector },
    logger,
    addPathDirectories,
    resolveOnPath: jest.fn(async () => 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe'),
    platform: 'linux',
    env: { SystemRoot: 'C:\\Windows' },
    homeDir: '/home/me',
    now: () => 1000,
    killTree,
    ...overrides,
  });
  const states: CliInstallState[] = [];
  const onState = (state: CliInstallState) => states.push(state);
  return { runner, spawner, handles, cliDetection, claudeDetector, killTree, addPathDirectories, logger, states, onState };
}

describe('CliInstallRunner', () => {
  afterEach(() => jest.useRealTimers());

  describe('argv per OS', () => {
    it('POSIX bash installer: constant script, URL as $1, home cwd, detached, stdin ended', async () => {
      const t = setup();
      const result = await t.runner.start('claude-cli', t.onState);
      expect(result.ok).toBe(true);
      expect(t.spawner.spawnProcess).toHaveBeenCalledWith(expect.objectContaining({
        command: '/bin/bash',
        args: ['-c', '(set -o pipefail) 2>/dev/null && set -o pipefail; curl -fsSL "$1" | bash', 'ptah-install', 'https://claude.ai/install.sh'],
        cwd: '/home/me',
        detached: true,
      }));
      expect(t.handles[0].stdin.end).toHaveBeenCalled();
      expect(t.states[0]).toMatchObject({ providerId: 'claude-cli', status: 'running', lines: [] });
    });

    it('passes an allowlisted env: no provider secrets reach the installer', async () => {
      const t = setup({
        env: {
          PATH: '/usr/bin:/bin',
          HOME: '/home/me',
          HTTPS_PROXY: 'http://proxy:8080',
          LC_ALL: 'C.UTF-8',
          ANTHROPIC_API_KEY: 'sk-secret',
          ANTHROPIC_AUTH_TOKEN: 'token-secret',
          OPENAI_API_KEY: 'sk-openai',
          GITHUB_TOKEN: 'ghp-secret',
        },
      });
      await t.runner.start('claude-cli', t.onState);
      const request = (t.spawner.spawnProcess.mock.calls[0] as unknown[])[0] as {
        env: Record<string, string | undefined>;
      };
      expect(request.env).toEqual({
        PATH: '/usr/bin:/bin',
        HOME: '/home/me',
        HTTPS_PROXY: 'http://proxy:8080',
        LC_ALL: 'C.UTF-8',
      });
    });

    it('POSIX sh installer for Codex', async () => {
      const t = setup();
      await t.runner.start('openai-codex', t.onState);
      expect(t.spawner.spawnProcess).toHaveBeenCalledWith(expect.objectContaining({
        command: '/bin/sh',
        args: ['-c', '(set -o pipefail) 2>/dev/null && set -o pipefail; curl -fsSL "$1" | sh', 'ptah-install', 'https://chatgpt.com/codex/install.sh'],
      }));
    });

    it('Windows script: full powershell.exe path and an encoded constant command', async () => {
      const t = setup({ platform: 'win32', homeDir: 'C:\\Users\\me' });
      await t.runner.start('kimi-cli', t.onState);
      const request = (t.spawner.spawnProcess.mock.calls[0] as unknown[])[0] as {
        command: string; args: string[]; detached: boolean;
      };
      expect(request.command).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
      expect(request.args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
      expect(Buffer.from(request.args[5], 'base64').toString('utf16le')).toBe(
        "$ErrorActionPreference='Stop'; irm 'https://code.kimi.ai/kimi-code/install.ps1' | iex",
      );
      expect(request.detached).toBe(false);
    });

    it('Windows winget: resolved winget path and the pinned argv (A2)', async () => {
      const t = setup({ platform: 'win32', homeDir: 'C:\\Users\\me' });
      await t.runner.start('copilot-cli', t.onState);
      expect(t.spawner.spawnProcess).toHaveBeenCalledWith(expect.objectContaining({
        command: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe',
        args: ['install', '--id', 'GitHub.Copilot', '--exact', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'],
      }));
    });

    it('Windows winget missing is no-installer, nothing spawned', async () => {
      const t = setup({ platform: 'win32', resolveOnPath: async () => null });
      await expect(t.runner.start('copilot-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'no-installer' });
      expect(t.spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it('an unsupported OS is unavailable', async () => {
      const t = setup({ platform: 'freebsd' });
      await expect(t.runner.start('claude-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    });
  });

  describe('start guards', () => {
    it('already-installed from the last detection row (A7)', async () => {
      const t = setup({}, { last: row('kimi') });
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'already-installed' });
      expect(t.cliDetection.getDetection).toHaveBeenCalledWith('kimi', { waitForFresh: false });
      expect(t.spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it('Claude uses the Claude Code detector, not the bundled SDK row', async () => {
      const t = setup({}, { claude: { path: '/home/me/.local/bin/claude' } });
      await expect(t.runner.start('claude-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'already-installed' });
      expect(t.claudeDetector.findExecutable).toHaveBeenCalled();
      expect(t.claudeDetector.clearCache).not.toHaveBeenCalled();
      expect(t.cliDetection.getDetection).not.toHaveBeenCalled();
    });

    it("Codex: Ptah's bundled copy does not count as installed", async () => {
      const t = setup({}, { last: row('codex', { codexSource: 'bundled' }) });
      await expect(t.runner.start('openai-codex', t.onState)).resolves.toMatchObject({ ok: true });
    });

    it('a second start while one runs is already-running', async () => {
      const t = setup();
      const first = t.runner.start('antigravity-cli', t.onState);
      await expect(t.runner.start('antigravity-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'already-running' });
      await first;
      await expect(t.runner.start('antigravity-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'already-running' });
      expect(t.spawner.spawnProcess).toHaveBeenCalledTimes(1);
    });
  });

  describe('exit handling', () => {
    it('exit 0: adds the install dirs, refreshes detection and succeeds', async () => {
      const t = setup({}, { afterRefresh: [row('kimi')] });
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('close', 0, null);
      await settle();
      expect(t.addPathDirectories).toHaveBeenCalledWith(['/home/me/.local/bin', '/home/me/.kimi-code/bin']);
      // Forced: a scan that began before the binary existed is never joined.
      expect(t.cliDetection.refresh).toHaveBeenCalledWith({ force: true });
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'succeeded', exitCode: 0, endedAt: 1000 });
      expect(t.logger.info).toHaveBeenCalledWith('[cli-setup] install kimi-cli succeeded exit=0');
    });

    it('exit 0 but the binary is still missing: not-found-after-install', async () => {
      const t = setup({}, { afterRefresh: [row('kimi', { installed: false })] });
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('close', 0, null);
      await settle();
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', errorCode: 'not-found-after-install' });
    });

    it('Claude exit 0 re-checks the Claude Code detector with a cleared cache', async () => {
      const t = setup();
      await t.runner.start('claude-cli', t.onState);
      t.claudeDetector.findExecutable.mockResolvedValueOnce({ path: '/home/me/.local/bin/claude' });
      t.handles[0].emit('close', 0, null);
      await settle();
      expect(t.claudeDetector.clearCache).toHaveBeenCalled();
      expect(t.runner.getState('claude-cli')?.status).toBe('succeeded');
    });

    it('exit 0 with a probe that could not finish is verification-incomplete, not not-found', async () => {
      const t = setup({}, { afterRefresh: [row('kimi', { installed: false, probeIncomplete: true })] });
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('close', 0, null);
      await settle();
      expect(t.runner.getState('kimi-cli')).toMatchObject({
        status: 'failed', exitCode: 0, errorCode: 'verification-incomplete',
      });
    });

    it('a non-zero exit is failed / exit-nonzero', async () => {
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('close', 2, null);
      await settle();
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', exitCode: 2, errorCode: 'exit-nonzero' });
      expect(t.addPathDirectories).not.toHaveBeenCalled();
      // The provider is free again.
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toMatchObject({ ok: true });
    });

    it('an error after close does not overwrite the exit outcome', async () => {
      const t = setup({}, { afterRefresh: [row('kimi')] });
      await t.runner.start('kimi-cli', t.onState);
      // Exit 0 starts the re-detection; an error during it changes nothing.
      t.handles[0].emit('close', 0, null);
      t.handles[0].emit('error', new Error('late'));
      await settle();
      expect(t.runner.getState('kimi-cli')?.status).toBe('succeeded');
    });

    it('a spawn error is failed / spawn-failed', async () => {
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('error', new Error('ENOENT'));
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', errorCode: 'spawn-failed' });
    });

    it('a spawner that throws is failed / spawn-failed, published, and frees the provider', async () => {
      const t = setup();
      t.spawner.spawnProcess.mockImplementationOnce(() => {
        throw new Error('EACCES');
      });
      const result = await t.runner.start('kimi-cli', t.onState);
      expect(result).toMatchObject({ ok: true, state: { status: 'failed', errorCode: 'spawn-failed' } });
      expect(t.states).toEqual([expect.objectContaining({ status: 'failed', errorCode: 'spawn-failed' })]);
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', errorCode: 'spawn-failed' });
      expect(t.logger.warn).toHaveBeenCalledWith('[cli-setup] install kimi-cli spawn threw', expect.any(Error));
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toMatchObject({ ok: true, state: { status: 'running' } });
    });
  });

  describe('cancel and timeout', () => {
    it('cancel kills the process tree first, then publishes cancelled', async () => {
      const t = setup();
      let releaseKill: (() => void) | undefined;
      t.killTree.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseKill = resolve; }));
      await t.runner.start('kimi-cli', t.onState);
      const cancelled = t.runner.cancel('kimi-cli');
      await settle();
      expect(t.killTree).toHaveBeenCalledWith(4242, 'SIGKILL', expect.any(Function));
      // Not published before the kill is confirmed.
      expect(t.runner.getState('kimi-cli')?.status).toBe('running');
      // The close the kill causes does not decide the final state.
      t.handles[0].emit('close', null, 'SIGKILL');
      await settle();
      expect(t.runner.getState('kimi-cli')?.status).toBe('running');
      // A second cancel during the kill is refused.
      await expect(t.runner.cancel('kimi-cli')).resolves.toBe(false);
      releaseKill?.();
      await expect(cancelled).resolves.toBe(true);
      expect(t.runner.getState('kimi-cli')?.status).toBe('cancelled');
      expect(t.states.filter((s) => s.status !== 'running')).toHaveLength(1);
      await expect(t.runner.cancel('kimi-cli')).resolves.toBe(false);
    });

    it('a failed kill publishes failed / kill-failed and cancel resolves false', async () => {
      const t = setup();
      t.killTree.mockImplementationOnce(async (_pid, _signal, onError) => {
        onError?.(new Error('EPERM'));
      });
      await t.runner.start('kimi-cli', t.onState);
      await expect(t.runner.cancel('kimi-cli')).resolves.toBe(false);
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', errorCode: 'kill-failed' });
      expect(t.states.some((s) => s.status === 'cancelled')).toBe(false);
      expect(t.logger.warn).toHaveBeenCalledWith('[cli-setup] install kimi-cli tree kill failed', expect.any(Error));
    });

    it('cancel does not signal a pid whose installer closed meanwhile; the real exit decides', async () => {
      const t = setup({}, { afterRefresh: [row('kimi')] });
      await t.runner.start('kimi-cli', t.onState);
      const cancelled = t.runner.cancel('kimi-cli');
      t.handles[0].emit('close', 0, null);
      await expect(cancelled).resolves.toBe(false);
      expect(t.killTree).not.toHaveBeenCalled();
      expect(t.runner.getState('kimi-cli')?.status).toBe('succeeded');
      expect(t.states.some((s) => s.status === 'cancelled')).toBe(false);
    });

    it('a cancel that races a failing exit reports the exit, not cancelled', async () => {
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      const cancelled = t.runner.cancel('kimi-cli');
      t.handles[0].emit('close', 3, null);
      await expect(cancelled).resolves.toBe(false);
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', exitCode: 3, errorCode: 'exit-nonzero' });
    });

    it('a failed kill keeps the installer owned: no second start until it closes', async () => {
      const t = setup();
      t.killTree.mockImplementationOnce(async (_pid, _signal, onError) => {
        onError?.(new Error('EPERM'));
      });
      await t.runner.start('kimi-cli', t.onState);
      await t.runner.cancel('kimi-cli');
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'already-running' });
      expect(t.spawner.spawnProcess).toHaveBeenCalledTimes(1);
      // The close does not change the published kill-failed state.
      t.handles[0].emit('close', null, 'SIGKILL');
      await settle();
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', errorCode: 'kill-failed' });
      expect(t.cliDetection.refresh).not.toHaveBeenCalled();
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toMatchObject({ ok: true });
      expect(t.spawner.spawnProcess).toHaveBeenCalledTimes(2);
    });

    it('terminateAll still kills an installer whose cancel kill failed', async () => {
      const t = setup();
      t.killTree.mockImplementationOnce(async (_pid, _signal, onError) => {
        onError?.(new Error('EPERM'));
      });
      await t.runner.start('kimi-cli', t.onState);
      await t.runner.cancel('kimi-cli');
      const published = t.states.length;
      t.runner.terminateAll();
      expect(t.killTree).toHaveBeenCalledTimes(2);
      expect(t.states).toHaveLength(published);
      t.runner.terminateAll();
      expect(t.killTree).toHaveBeenCalledTimes(2);
    });

    it('cancel with nothing running is false', async () => {
      await expect(setup().runner.cancel('kimi-cli')).resolves.toBe(false);
    });

    it('times out after 10 minutes, kills the tree, then publishes timeout', async () => {
      jest.useFakeTimers();
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      jest.advanceTimersByTime(CLI_INSTALL_TIMEOUT_MS - 1);
      expect(t.runner.getState('kimi-cli')?.status).toBe('running');
      jest.advanceTimersByTime(1);
      await settle();
      expect(t.killTree).toHaveBeenCalledWith(4242, 'SIGKILL', expect.any(Function));
      expect(t.runner.getState('kimi-cli')?.status).toBe('timeout');
    });

    it('a timeout whose kill fails is failed / kill-failed', async () => {
      jest.useFakeTimers();
      const t = setup();
      t.killTree.mockImplementationOnce(async (_pid, _signal, onError) => {
        onError?.(new Error('taskkill failed (exit code 1)'));
      });
      await t.runner.start('kimi-cli', t.onState);
      jest.advanceTimersByTime(CLI_INSTALL_TIMEOUT_MS);
      await settle();
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'failed', errorCode: 'kill-failed' });
    });
  });

  describe('timeout during post-install detection', () => {
    it('publishes timeout at the deadline while detection hangs, and ignores its late result', async () => {
      jest.useFakeTimers();
      const t = setup();
      let releaseRefresh: ((rows: CliDetectionResult[]) => void) | undefined;
      t.cliDetection.refresh.mockImplementation(() => new Promise((resolve) => { releaseRefresh = resolve; }));
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('close', 0, null);
      await settle();
      expect(t.cliDetection.refresh).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(CLI_INSTALL_TIMEOUT_MS);
      await settle();
      expect(t.killTree).not.toHaveBeenCalled();
      // Detection is not started a second time.
      expect(t.cliDetection.refresh).toHaveBeenCalledTimes(1);
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'timeout', exitCode: 0 });
      releaseRefresh?.([row('kimi')]);
      await settle();
      expect(t.runner.getState('kimi-cli')?.status).toBe('timeout');
      expect(t.states.filter((s) => s.status !== 'running')).toHaveLength(1);
      // The provider is free again.
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toMatchObject({ ok: true });
    });

    it('a cancel racing a clean exit stays bounded by the timeout', async () => {
      jest.useFakeTimers();
      const t = setup();
      t.cliDetection.refresh.mockImplementation(() => new Promise(() => undefined));
      await t.runner.start('kimi-cli', t.onState);
      // Resolves only with the hung detection, so it is not awaited.
      void t.runner.cancel('kimi-cli');
      t.handles[0].emit('close', 0, null);
      await settle();
      jest.advanceTimersByTime(CLI_INSTALL_TIMEOUT_MS);
      await settle();
      expect(t.runner.getState('kimi-cli')?.status).toBe('timeout');
      expect(t.killTree).not.toHaveBeenCalled();
    });
  });

  describe('terminateAll (app quit)', () => {
    it('kills every running tree in the same tick, abandons the runs and publishes nothing', async () => {
      jest.useFakeTimers();
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      await t.runner.start('openai-codex', t.onState);
      const published = t.states.length;

      t.runner.terminateAll();
      expect(t.killTree).toHaveBeenCalledTimes(2);
      expect(t.killTree).toHaveBeenCalledWith(4242, 'SIGKILL', expect.any(Function));
      expect(t.states).toHaveLength(published);
      // Timers are cleared: the timeout never fires a second kill.
      jest.advanceTimersByTime(CLI_INSTALL_TIMEOUT_MS);
      await settle();
      expect(t.killTree).toHaveBeenCalledTimes(2);
      // Late events of an abandoned run change nothing.
      t.handles[0].emit('close', 0, null);
      await settle();
      expect(t.cliDetection.refresh).not.toHaveBeenCalled();
      expect(t.states).toHaveLength(published);
      // Idempotent.
      t.runner.terminateAll();
      expect(t.killTree).toHaveBeenCalledTimes(2);
    });

    it('does not signal a run whose installer already closed', async () => {
      const t = setup();
      let releaseRefresh: ((rows: CliDetectionResult[]) => void) | undefined;
      t.cliDetection.refresh.mockImplementationOnce(() => new Promise((resolve) => { releaseRefresh = resolve; }));
      await t.runner.start('kimi-cli', t.onState);
      t.handles[0].emit('close', 0, null);
      await settle();
      t.runner.terminateAll();
      expect(t.killTree).not.toHaveBeenCalled();
      releaseRefresh?.([row('kimi')]);
      await settle();
      expect(t.runner.getState('kimi-cli')?.status).toBe('cancelled');
    });

    it('leaves no running state behind and refuses later starts', async () => {
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      const published = t.states.length;
      t.runner.terminateAll();
      expect(t.runner.getState('kimi-cli')).toMatchObject({ status: 'cancelled', endedAt: 1000 });
      expect(t.states).toHaveLength(published);
      await expect(t.runner.start('kimi-cli', t.onState)).resolves.toEqual({ ok: false, reason: 'unavailable' });
      expect(t.spawner.spawnProcess).toHaveBeenCalledTimes(1);
    });

    it('a start whose pre-checks span the quit does not spawn', async () => {
      const t = setup();
      let releaseDetection: ((row: CliDetectionResult | undefined) => void) | undefined;
      t.cliDetection.getDetection.mockImplementationOnce(
        () => new Promise((resolve) => { releaseDetection = resolve; }),
      );
      const started = t.runner.start('kimi-cli', t.onState);
      await settle();
      t.runner.terminateAll();
      releaseDetection?.(undefined);
      await expect(started).resolves.toEqual({ ok: false, reason: 'unavailable' });
      expect(t.spawner.spawnProcess).not.toHaveBeenCalled();
    });
  });

  describe('output', () => {
    it.each(['cancelled', 'failed'] as const)('filters both pipes before state and every push when %s', async (status) => {
      jest.useFakeTimers();
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      const handle = t.handles[0];
      const secret = 'fixture-sensitive-tail';
      handle.stdout.emit('data', 'token=' + 'x'.repeat(4088));
      handle.stderr.emit('data', 'stderr progress\r');
      handle.stdout.emit('data', secret);
      handle.stderr.emit('data', 'password=' + 'y'.repeat(4096));
      handle.stdout.emit('data', '\n' + 'x'.repeat(489) + ' Bearer ' + secret + '\n');
      handle.stderr.emit('data', secret + '\n');
      handle.stdout.emit('data', 'token=' + secret);
      jest.advanceTimersByTime(CLI_INSTALL_FLUSH_MS);
      const runningLines = [
        { stream: 'stderr', text: 'stderr progress' },
        { stream: 'stdout', text: '[long line removed]' },
        { stream: 'stdout', text: ('x'.repeat(489) + ' Bearer [removed]').slice(0, 500) },
        { stream: 'stderr', text: '[long line removed]' },
      ];
      expect(t.runner.getState('kimi-cli')?.lines).toEqual(runningLines);
      if (status === 'cancelled') await t.runner.cancel('kimi-cli');
      else handle.emit('close', 2, null);
      await settle();
      const final = t.runner.getState('kimi-cli');
      expect(final).toMatchObject({ status, lines: [...runningLines, { stream: 'stdout', text: 'token=[removed]' }] });
      expect(t.states.map((state) => state.lines)).toEqual([[], runningLines, final?.lines]);
    });

    it('strips ANSI, caps lines at 200 x 500 chars and coalesces pushes', async () => {
      jest.useFakeTimers();
      const t = setup();
      await t.runner.start('kimi-cli', t.onState);
      expect(t.states).toHaveLength(1);

      const many = Array.from({ length: 250 }, (_, i) => `\x1b[32mline ${i}\x1b[0m`).join('\n');
      t.handles[0].stdout.emit('data', Buffer.from(`${many}\n`));
      t.handles[0].stderr.emit('data', `${'x'.repeat(600)}\r\npartial`);
      expect(t.states).toHaveLength(1);

      jest.advanceTimersByTime(CLI_INSTALL_FLUSH_MS);
      expect(t.states).toHaveLength(2);
      const lines = t.states[1].lines;
      expect(lines).toHaveLength(200);
      expect(lines[lines.length - 1]).toEqual({ stream: 'stderr', text: 'x'.repeat(500) });
      expect(lines[lines.length - 2]).toEqual({ stream: 'stdout', text: 'line 249' });
      expect(lines.every((l) => !l.text.includes('\x1b'))).toBe(true);

      // The trailing partial line is flushed when the process closes.
      t.handles[0].emit('close', 1, null);
      await settle();
      const final = t.runner.getState('kimi-cli');
      expect(final?.lines[final.lines.length - 1]).toEqual({ stream: 'stderr', text: 'partial' });
      // Output lines never reach the log.
      expect(JSON.stringify(t.logger.info.mock.calls)).not.toContain('line 249');
    });
  });
});
