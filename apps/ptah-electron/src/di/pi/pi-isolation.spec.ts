import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { UtilityProcess } from 'electron';
import { piBundleDir, piEnvironment, piProcessFactory } from './pi-isolation';
import { preparePiBootstrap } from './pi-protocol';

describe('Pi worker launch', () => {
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
  it('requires the sibling bundle, drains output, and removes private directories only on actual exit', async () => {
    const bundle = mkdtempSync(join(tmpdir(), 'pi-test-'));
    const child = Object.assign(new EventEmitter(), {
      stdout: { resume: jest.fn() },
      stderr: { resume: jest.fn() },
      pid: 321,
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
});
