import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import type { UtilityProcess } from 'electron';
import { defaultOrphanCleanupDependencies } from '@ptah-extension/platform-core';
import * as shells from './pi-worker-shells';
import { signalProcessGroup } from '../safe-pid';
import {
  piBundleDir,
  piEnvironment,
  piProcessFactory,
  piUserEnvironment,
} from './pi-isolation';
import {
  preparePiBootstrap,
  PI_SHELL_PREFIX,
  piShellEnvironment,
} from './pi-protocol';

const shellValues = (env: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(env).map(([name, value]) => [PI_SHELL_PREFIX + name, value]),
  );

describe('Pi worker launch', () => {
  it.each([
    ['linux', 'query', false],
    ['linux', 'survivor', true],
    ['win32', 'query', false],
    ['win32', 'raced kill', false],
    ['win32', 'survivor', true],
  ] as const)(
    'closes on %s cleanup %s; rejects only a confirmed survivor',
    async (platform, failure, survives) => {
      const bundle = mkdtempSync(join(tmpdir(), 'pi-cleanup-spec-'));
      const platformDescriptor = Object.getOwnPropertyDescriptor(
        process,
        'platform',
      );
      if (!platformDescriptor) throw new Error('Missing platform descriptor');
      const envMock = jest.replaceProperty(process, 'env', {
        ...process.env,
        SystemRoot: bundle,
      });
      Object.defineProperty(process, 'platform', {
        ...platformDescriptor,
        value: platform,
      });
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const stopped = jest
        .spyOn(shells, 'stopWorkerShellsAsync')
        .mockRejectedValue(
          failure === 'survivor'
            ? new shells.WorkerShellSurvivorError(321)
            : Error('ps unavailable'),
        );
      const rows = [
        {
          ProcessId: 322,
          ParentProcessId: 321,
          CreationDate: new Date().toISOString(),
        },
      ];
      const query = jest.spyOn(defaultOrphanCleanupDependencies, 'query');
      if (failure === 'query')
        query.mockRejectedValue(Error('CIM unavailable'));
      else if (failure === 'raced kill')
        query
          .mockResolvedValueOnce(rows)
          .mockResolvedValueOnce(rows)
          .mockResolvedValue([]);
      else query.mockResolvedValue(rows);
      const kill = jest
        .spyOn(defaultOrphanCleanupDependencies, 'kill')
        .mockRejectedValue(Error('taskkill failed'));
      const child = Object.assign(new EventEmitter(), { pid: 321 });
      try {
        writeFileSync(join(bundle, 'pi-worker.mjs'), '');
        const worker = piProcessFactory(bundle, {
          fork: () => child as unknown as UtilityProcess,
        })();
        const result = survives
          ? expect(worker.exited).rejects.toThrow('survived cleanup')
          : expect(worker.exited).resolves.toBeUndefined();
        child.emit('exit');
        await result;
        // A failed kill of a process that is gone is not a cleanup failure.
        if (failure === 'raced kill') expect(warn).not.toHaveBeenCalled();
        else expect(warn).toHaveBeenCalledWith('PI_SHELL_CLEANUP_FAILED Error');
      } finally {
        kill.mockRestore();
        query.mockRestore();
        stopped.mockRestore();
        warn.mockRestore();
        Object.defineProperty(process, 'platform', platformDescriptor);
        envMock.restore();
        rmSync(bundle, { recursive: true, force: true });
      }
    },
  );
  it.each(['/', '\\'])(
    'resolves packaged worker paths with %s separators',
    (sep) => {
      const dir = ['resources', 'app.asar', 'main'].join(sep);
      expect(piBundleDir(dir, true)).toBe(
        ['resources', 'app.asar.unpacked', 'main'].join(sep),
      );
      expect(piBundleDir(dir, false)).toBe(dir);
      expect(piBundleDir('other-app.asar', true)).toBe('other-app.asar');
    },
  );

  it.each([
    ['linux', '/home/example'],
    ['darwin', '/Users/example'],
  ] as const)('gives shell commands the user home on %s', (platform, home) => {
    const user = {
      HOME: home,
      GH_CONFIG_DIR: home + '/gh',
      GIT_CONFIG_GLOBAL: home + '/git/config',
      NPM_CONFIG_USERCONFIG: home + '/npmrc',
      XDG_CONFIG_HOME: home + '/settings',
      SSH_AUTH_SOCK: '/run/agent',
      https_proxy: 'http://proxy.example:8080',
      HTTPS_PROXY: 'http://proxy.example:8080',
    };
    const app = {
      PATH: '/opt/tools:/usr/bin',
      LANG: '',
      GH_TOKEN: 'plain words',
      ANTHROPIC_API_KEY: 'plain words',
      PI_FIXTURE_SECRET: 'plain words',
      NODE_ENV: 'production',
      NODE_OPTIONS: '--inspect',
      TMPDIR: '/tmp/app',
    };
    expect(piUserEnvironment({ ...user, ...app }, platform)).toEqual(user);
    // An app that starts from the desktop can miss HOME.
    expect(piUserEnvironment({}, platform, () => home)).toEqual({ HOME: home });
    expect(piUserEnvironment({ HOME: '' }, platform, () => home)).toEqual({
      HOME: home,
    });
  });

  it('gives shell commands the user profile on Windows', () => {
    const home = 'C:\\Users\\example';
    const user = {
      UserProfile: home,
      APPDATA: home + '\\AppData\\Roaming',
      LOCALAPPDATA: home + '\\AppData\\Local',
      SystemRoot: 'C:\\Windows',
      HTTPS_PROXY: 'http://proxy.example:8080',
    };
    expect(
      piUserEnvironment(
        {
          ...user,
          Path: 'C:\\Tools',
          Temp: 'C:\\Temp',
          OPENAI_API_KEY: 'plain words',
        },
        'win32',
      ),
    ).toEqual(user);
    expect(piUserEnvironment({}, 'win32', () => home)).toEqual({
      USERPROFILE: home,
    });
  });

  it('finds the account home when HOME is empty', () => {
    const before = process.env['HOME'];
    process.env['HOME'] = '';
    try {
      expect(piUserEnvironment({}, 'linux')).toEqual({
        HOME: userInfo().homedir,
      });
    } finally {
      if (before === undefined) delete process.env['HOME'];
      else process.env['HOME'] = before;
    }
  });

  it.each([
    ['linux', 'C.UTF-8'],
    ['darwin', 'en_US.UTF-8'],
  ] as const)(
    'keeps temporary files private and sets a language on %s',
    (platform, lang) => {
      const own = piEnvironment(join(tmpdir(), 'private'));
      const shared = {
        PATH: own['PATH'],
        TMPDIR: own['TMPDIR'],
        TEMP: own['TEMP'],
        TMP: own['TMP'],
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
      };
      const user = { HOME: '/home/example' };
      const secret = { ANTHROPIC_API_KEY: 'plain words' };
      expect(
        piShellEnvironment(own, { ...shellValues(user), ...secret }, platform),
      ).toEqual({ ...shared, ...user, LANG: lang });
      const greek = { ...user, LC_ALL: 'el_GR.UTF-8' };
      expect(piShellEnvironment(own, shellValues(greek), platform)).toEqual({
        ...shared,
        ...greek,
      });
      expect(piShellEnvironment(own, secret, platform)).toEqual(own);
    },
  );

  it('replaces inherited launch and secret variables, then strips Electron session bus before SDK import', () => {
    const prev = process.env['PI_FIXTURE_SECRET'];
    process.env['PI_FIXTURE_SECRET'] = 'synthetic';
    try {
      const env = piEnvironment(join(tmpdir(), 'private'));
      expect(Object.keys(env).sort()).toEqual(
        [
          'HOME',
          'USERPROFILE',
          'TMPDIR',
          'TEMP',
          'TMP',
          'XDG_CONFIG_HOME',
          'APPDATA',
          'LOCALAPPDATA',
          'XDG_CACHE_HOME',
          'PI_CODING_AGENT_DIR',
          'LANG',
          'PI_OFFLINE',
          'PI_SKIP_VERSION_CHECK',
          'PATH',
          ...(process.platform === 'win32'
            ? [
                'SystemRoot',
                ...[
                  'ProgramFiles',
                  'ProgramFiles(x86)',
                  'ComSpec',
                  'PATHEXT',
                ].filter((name) => process.env[name]),
              ]
            : []),
        ].sort(),
      );
      env['DBUS_SESSION_BUS_ADDRESS'] = 'synthetic';
      preparePiBootstrap(env);
      expect(env['DBUS_SESSION_BUS_ADDRESS']).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env['PI_FIXTURE_SECRET'];
      else process.env['PI_FIXTURE_SECRET'] = prev;
    }
  });
  it('resolves exited when scratch removal fails', async () => {
    const bundle = mkdtempSync(join(tmpdir(), 'pi-test-'));
    const child = new EventEmitter();
    let root = '';
    try {
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const worker = piProcessFactory(bundle, {
        fork: (_path, _args, opts) => {
          root = String(opts?.cwd);
          return child as unknown as UtilityProcess;
        },
      })();
      const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
      const remove = jest.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
        throw Error('EBUSY');
      });
      try {
        child.emit('exit');
        await expect(worker.exited).resolves.toBeUndefined();
        expect(remove).toHaveBeenCalledTimes(1);
      } finally {
        remove.mockRestore();
      }
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
      rmSync(bundle, { recursive: true, force: true });
    }
  });
  it('cleans the scratch folder when fork throws', () => {
    const bundle = mkdtempSync(join(tmpdir(), 'pi-test-'));
    let root = '';
    try {
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const spawn = piProcessFactory(bundle, {
        fork: (_path, _args, opts) => {
          root = String(opts?.cwd);
          throw Error('fork failed');
        },
      });
      expect(spawn).toThrow('fork failed');
      expect(root).toContain('ptah-pi-');
      expect(existsSync(root)).toBe(false);
    } finally {
      rmSync(bundle, { recursive: true, force: true });
    }
  });
  // Windows shells do not use POSIX process groups.
  (process.platform === 'win32' ? it.skip : it).each([
    ['a background command', 'sleep 30 & echo ready; wait'],
    ['a command without its parent', '(sleep 30 &); echo ready; sleep 30'],
    [
      'a command that leads its own group',
      // The inner shell stands for `timeout`, which macOS does not have.
      `"$NODE" -e "require('node:child_process').spawn('sleep', ['30'], { detached: true, stdio: 'inherit', windowsHide: true }).once('spawn', () => console.log('ready'))"`,
    ],
  ])(
    'closes the detached shell and %s when the worker is killed',
    async (_case, command) => {
      const bundle = mkdtempSync(join(tmpdir(), 'pi-test-'));
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const child = spawn(
        process.execPath,
        [
          '-e',
          `
        const shell = require('node:child_process').spawn('/bin/sh', [
          '-c', ${JSON.stringify(command)}
        ], {
          detached: true,
          windowsHide: true,
          stdio: ['ignore', 1, 2],
          env: { ...process.env, NODE: process.execPath },
        });
        process.send(shell.pid);
      `,
        ],
        { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true },
      );
      let shellPid: number | undefined;
      try {
        if (!child.stdout) throw Error('Missing worker stdout');
        const ready = once(child.stdout, 'data');
        const outputClosed = once(child.stdout, 'end');
        const message = once(child, 'message');
        const worker = piProcessFactory(bundle, {
          fork: () => child as unknown as UtilityProcess,
        })();
        const [pid] = await message;
        if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1)
          throw Error('Missing shell pid');
        shellPid = pid;
        await ready;
        worker.kill();
        await worker.exited;
        // The sleep inherits stdout. EOF confirms every writer closed it.
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            outputClosed,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(Error('Shell output remained open')),
                1500,
              );
            }),
          ]);
          shellPid = undefined;
        } finally {
          clearTimeout(timer);
        }
      } finally {
        if (shellPid !== undefined) {
          try {
            signalProcessGroup(shellPid, 'SIGKILL');
          } catch {
            // degradation-audit: cleanup — the test shell may have already exited.
          }
        }
        child.kill('SIGKILL');
        rmSync(bundle, { recursive: true, force: true });
      }
    },
  );

  it('requires the sibling bundle, drains output, and removes private directories only on actual exit', async () => {
    const bundle = mkdtempSync(join(tmpdir(), 'pi-test-'));
    const child = Object.assign(new EventEmitter(), {
      stdout: { resume: jest.fn() },
      stderr: { resume: jest.fn() },
      pid: process.platform === 'win32' ? undefined : 321,
      kill: jest.fn(),
      postMessage: jest.fn(),
    });
    const fork = jest.fn<
      UtilityProcess,
      Parameters<typeof import('electron').utilityProcess.fork>
    >(() => child as unknown as UtilityProcess);
    try {
      const spawn = piProcessFactory(bundle, { fork });
      expect(spawn).toThrow('bundle');
      expect(fork).not.toHaveBeenCalled();
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const process = spawn(),
        options = fork.mock.calls[0][2];
      if (!options) throw new Error('Missing fork options');
      const root = String(options.cwd);
      expect(root).not.toBe(bundle);
      expect(options.env).toMatchObject({ HOME: root });
      expect(options.env).toMatchObject(shellValues(piUserEnvironment()));
      expect(
        piShellEnvironment(piEnvironment(root), { ...options.env }),
      ).not.toHaveProperty('OWNER');
      expect(existsSync(join(root, 'agent'))).toBe(true);
      expect(child.stdout.resume).toHaveBeenCalledTimes(1);
      expect(child.stderr.resume).toHaveBeenCalledTimes(1);
      const kill = jest.spyOn(global.process, 'kill').mockReturnValue(true);
      try {
        process.kill();
        if (global.process.platform === 'win32')
          expect(child.kill).toHaveBeenCalled();
        else expect(kill).toHaveBeenCalledWith(321, 'SIGKILL');
      } finally {
        kill.mockRestore();
      }
      expect(existsSync(root)).toBe(true);
      child.emit('exit', 1);
      await process.exited;
      expect(existsSync(root)).toBe(false);
    } finally {
      rmSync(bundle, { recursive: true, force: true });
    }
  });

  it('uses Windows snapshot cleanup safely without job assignment, skipping unlinked orphan grandchildren and missing CreationDate', async () => {
    const bundle = mkdtempSync(join(tmpdir(), 'pi-win-safe-'));
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    );
    if (!platformDescriptor) throw new Error('Missing platform descriptor');
    const envMock = jest.replaceProperty(process, 'env', {
      ...process.env,
      SystemRoot: bundle,
    });
    Object.defineProperty(process, 'platform', {
      ...platformDescriptor,
      value: 'win32',
    });
    const now = Date.now();
    const rows = [
      // Verified direct child -> selected and killed
      {
        ProcessId: 401,
        ParentProcessId: 321,
        CreationDate: new Date(now).toISOString(),
      },
      // Unlinked orphan grandchild whose intermediate parent (999) exited -> skipped safely
      {
        ProcessId: 402,
        ParentProcessId: 999,
        CreationDate: new Date(now).toISOString(),
      },
      // Row with missing CreationDate -> skipped safely (cannot guard PID reuse)
      { ProcessId: 403, ParentProcessId: 321, CreationDate: null },
    ];
    const query = jest
      .spyOn(defaultOrphanCleanupDependencies, 'query')
      .mockResolvedValue(rows);
    const kill = jest
      .spyOn(defaultOrphanCleanupDependencies, 'kill')
      .mockResolvedValue(undefined);
    const child = Object.assign(new EventEmitter(), {
      pid: 321,
      kill: jest.fn(),
      stdout: { resume: jest.fn() },
      stderr: { resume: jest.fn() },
    });
    try {
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const worker = piProcessFactory(bundle, {
        fork: () => child as unknown as UtilityProcess,
      })();
      child.emit('exit', 0);
      await worker.exited;
      expect(kill).toHaveBeenCalledTimes(1);
      expect(kill).toHaveBeenCalledWith(401);
      expect(kill).not.toHaveBeenCalledWith(402);
      expect(kill).not.toHaveBeenCalledWith(403);
    } finally {
      kill.mockRestore();
      query.mockRestore();
      Object.defineProperty(process, 'platform', platformDescriptor);
      envMock.restore();
      rmSync(bundle, { recursive: true, force: true });
    }
  });

  it.each(['linux', 'win32'] as const)(
    'skips %s shell cleanup on clean idle-release exit and sweeps on crash exit',
    async (platform) => {
      const bundle = mkdtempSync(join(tmpdir(), 'pi-idle-preserve-'));
      const platformDescriptor = Object.getOwnPropertyDescriptor(
        process,
        'platform',
      );
      if (!platformDescriptor) throw new Error('Missing platform descriptor');
      const envMock = jest.replaceProperty(process, 'env', {
        ...process.env,
        SystemRoot: bundle,
      });
      Object.defineProperty(process, 'platform', {
        ...platformDescriptor,
        value: platform,
      });
      const posixSweep = jest
        .spyOn(shells, 'stopWorkerShellsAsync')
        .mockResolvedValue(undefined);
      const posixSyncSweep = jest
        .spyOn(shells, 'stopWorkerShells')
        .mockImplementation(() => undefined);
      const winQuery = jest
        .spyOn(defaultOrphanCleanupDependencies, 'query')
        .mockResolvedValue([]);
      const killSpy = jest.spyOn(global.process, 'kill').mockReturnValue(true);
      const child1 = Object.assign(new EventEmitter(), {
        pid: 321,
        kill: jest.fn(),
        stdout: { resume: jest.fn() },
        stderr: { resume: jest.fn() },
      });
      const child2 = Object.assign(new EventEmitter(), {
        pid: 322,
        kill: jest.fn(),
        stdout: { resume: jest.fn() },
        stderr: { resume: jest.fn() },
      });
      const children = [child1, child2];
      try {
        writeFileSync(join(bundle, 'pi-worker.mjs'), '');
        const spawnWorker = piProcessFactory(bundle, {
          fork: () => children.shift() as unknown as UtilityProcess,
        });
        const preserved: Array<{
          pid: number;
          startedAt: number;
          exitedAt: number;
        }> = [];
        // 1) Clean exit with preserveOnCleanExit -> true does NOT sweep and records preserved win32 worker
        const idleWorker = spawnWorker({
          shellOwner: 'chat-owner-1',
          preserveOnCleanExit: () => true,
          onPreserveWindowsWorker: (w) => preserved.push(w),
        });
        idleWorker.kill({ keepBackground: true });
        expect(posixSyncSweep).not.toHaveBeenCalled();
        child1.emit('exit', 0);
        await idleWorker.exited;
        expect(posixSweep).not.toHaveBeenCalled();
        expect(winQuery).not.toHaveBeenCalled();
        if (platform === 'win32') {
          expect(preserved).toEqual([
            {
              pid: 321,
              startedAt: expect.any(Number),
              exitedAt: expect.any(Number),
            },
          ]);
        } else {
          expect(preserved).toEqual([]);
        }

        // 2) Crash exit (non-zero code) sweeps even if preserveOnCleanExit -> true
        const crashedWorker = spawnWorker({
          shellOwner: 'chat-owner-1',
          preserveOnCleanExit: () => true,
        });
        child2.emit('exit', 1);
        await crashedWorker.exited;
        if (platform === 'linux') expect(posixSweep).toHaveBeenCalledTimes(1);
        else expect(winQuery).toHaveBeenCalledTimes(1);
      } finally {
        killSpy.mockRestore();
        winQuery.mockRestore();
        posixSyncSweep.mockRestore();
        posixSweep.mockRestore();
        Object.defineProperty(process, 'platform', platformDescriptor);
        envMock.restore();
        rmSync(bundle, { recursive: true, force: true });
      }
    },
  );

  it('logs only error code/name when shell cleanup fails, never stdout secrets or Error objects', async () => {
    const bundle = mkdtempSync(join(tmpdir(), 'pi-secret-log-'));
    const warnCalls: unknown[][] = [];
    const consoleWarn = jest
      .spyOn(console, 'warn')
      .mockImplementation((...args) => {
        warnCalls.push(args);
      });
    const fakeError = Object.assign(
      new Error('Command failed EXAMPLE_VALUE=do-not-log-msg'),
      {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        stdout: 'EXAMPLE_VALUE=do-not-log-stdout\n',
        stderr: 'EXAMPLE_VALUE=do-not-log-stderr\n',
      },
    );
    const syncSweep = jest
      .spyOn(shells, 'stopWorkerShells')
      .mockImplementation(() => {
        throw fakeError;
      });
    const asyncSweep = jest
      .spyOn(shells, 'stopWorkerShellsAsync')
      .mockRejectedValue(fakeError);
    const killSpy = jest.spyOn(global.process, 'kill').mockReturnValue(true);
    const child = Object.assign(new EventEmitter(), {
      pid: 321,
      kill: jest.fn(),
      stdout: { resume: jest.fn() },
      stderr: { resume: jest.fn() },
    });
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    );
    try {
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', {
          ...platformDescriptor,
          value: 'linux',
        });
      }
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const spawnedWarnings: string[] = [];
      const worker = piProcessFactory(bundle, {
        fork: () => child as unknown as UtilityProcess,
      })({ warn: (msg) => spawnedWarnings.push(msg) });
      worker.kill();
      child.emit('exit', 1);
      await worker.exited;
      expect(warnCalls).toEqual([
        ['PI_SHELL_CLEANUP_FAILED ERR_CHILD_PROCESS_STDIO_MAXBUFFER'],
      ]);
      expect(spawnedWarnings).toEqual([
        'PI_SHELL_CLEANUP_FAILED ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      ]);
      expect(JSON.stringify(warnCalls)).not.toContain('do-not-log');
      expect(JSON.stringify(spawnedWarnings)).not.toContain('do-not-log');
    } finally {
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
      killSpy.mockRestore();
      asyncSweep.mockRestore();
      syncSweep.mockRestore();
      consoleWarn.mockRestore();
      rmSync(bundle, { recursive: true, force: true });
    }
  });
});
