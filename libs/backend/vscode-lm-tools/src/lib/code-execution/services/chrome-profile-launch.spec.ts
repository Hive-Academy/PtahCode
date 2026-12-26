/**
 * Specs for the profile launch: flags, lock check, launch options, close.
 * No Chrome starts here; the launcher and the process are stubs.
 */

import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BrowserProfileLaunch } from '../namespace-builders/browser-namespace.builder';
import {
  BrowserProfileInUseError,
  buildProfileChromeFlags,
  checkProfileLock,
  closeProfileChrome,
  DROPPED_PROFILE_FLAGS,
  launchProfileChrome,
  PROFILE_CHROME_FLAGS,
  PROFILE_CLOSE_TIMEOUT_MS,
  sameProfileLaunch,
  type ProfileLockDeps,
} from './chrome-profile-launch';

const VIEWPORT = { width: 1280, height: 720 };

function codeError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

function lockDeps(overrides: Partial<ProfileLockDeps> = {}): ProfileLockDeps {
  return {
    platform: 'linux',
    hostname: () => 'my-host',
    readlink: jest.fn().mockRejectedValue(codeError('ENOENT')),
    probeOpen: jest.fn().mockRejectedValue(codeError('ENOENT')),
    kill: jest.fn(),
    ...overrides,
  };
}

function isDropped(flag: string): boolean {
  return DROPPED_PROFILE_FLAGS.some((dropped) =>
    dropped.endsWith('=') ? flag.startsWith(dropped) : flag === dropped,
  );
}

describe('profile flags', () => {
  it('keeps exactly the 10 reviewed flags', () => {
    expect([...PROFILE_CHROME_FLAGS].sort()).toEqual(
      [
        '--disable-sync',
        '--no-first-run',
        '--no-default-browser-check',
        '--metrics-recording-only',
        '--disable-default-apps',
        '--disable-domain-reliability',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--disable-hang-monitor',
      ].sort(),
    );
  });

  it.each([true, false])(
    'adds no dropped or duplicate flag (headless=%s)',
    (h) => {
      const flags = buildProfileChromeFlags(VIEWPORT, h);
      expect(flags.filter(isDropped)).toEqual([]);
      expect(new Set(flags).size).toBe(flags.length);
      expect(flags).toContain('--window-size=1280,720');
      expect(flags.includes('--headless')).toBe(h);
      expect(flags).toHaveLength(h ? 12 : 11);
    },
  );

  it('classifies every chrome-launcher default as kept or dropped', () => {
    const source = fs.readFileSync(
      path.join(
        path.dirname(require.resolve('chrome-launcher/package.json')),
        'dist/flags.js',
      ),
      'utf8',
    );
    const defaults = [...source.matchAll(/^ {4}'(--[^']+)'/gm)].map(
      (m) => m[1],
    );
    expect(defaults.length).toBe(23);
    for (const flag of defaults) {
      expect([flag, isDropped(flag)]).toEqual([
        flag,
        !PROFILE_CHROME_FLAGS.includes(flag),
      ]);
    }
  });
});

describe('checkProfileLock', () => {
  it('is free when the directory has no lock', async () => {
    await expect(checkProfileLock('/p', lockDeps())).resolves.toBe(false);
  });

  it('is in use while the process on this host lives', async () => {
    const deps = lockDeps({
      readlink: jest.fn().mockResolvedValue('my-host-4321'),
    });
    await expect(checkProfileLock('/p', deps)).resolves.toBe(true);
    expect(deps.readlink).toHaveBeenCalledWith(
      path.join('/p', 'SingletonLock'),
    );
    expect(deps.kill).toHaveBeenCalledWith(4321, 0);
  });

  it.each([
    ['ESRCH', false],
    ['EPERM', true],
  ])('with kill error %s, in use is %s', async (code, inUse) => {
    const deps = lockDeps({
      readlink: jest.fn().mockResolvedValue('my-host-4321'),
      kill: jest.fn(() => {
        throw codeError(code);
      }),
    });
    await expect(checkProfileLock('/p', deps)).resolves.toBe(inUse);
  });

  it.each(['other-host-4321', 'my-host-0', 'my-host-', 'garbage', ''])(
    'is in use, and signals no process, for the owner "%s"',
    async (owner) => {
      const deps = lockDeps({ readlink: jest.fn().mockResolvedValue(owner) });
      await expect(checkProfileLock('/p', deps)).resolves.toBe(true);
      expect(deps.kill).not.toHaveBeenCalled();
    },
  );

  it.each(['EINVAL', 'EACCES'])(
    'is in use when the lock cannot be read (%s)',
    async (code) => {
      const deps = lockDeps({
        readlink: jest.fn().mockRejectedValue(codeError(code)),
      });
      await expect(checkProfileLock('/p', deps)).resolves.toBe(true);
    },
  );

  it.each([
    ['EBUSY', true],
    ['EPERM', true],
    ['ENOENT', false],
  ])(
    'on Windows, an open that fails with %s: in use is %s',
    async (code, inUse) => {
      const deps = lockDeps({
        platform: 'win32',
        probeOpen: jest.fn().mockRejectedValue(codeError(code)),
      });
      await expect(checkProfileLock('/p', deps)).resolves.toBe(inUse);
      expect(deps.probeOpen).toHaveBeenCalledWith(path.join('/p', 'lockfile'));
    },
  );

  it('on Windows, a lockfile that opens is stale', async () => {
    const deps = lockDeps({
      platform: 'win32',
      probeOpen: jest.fn().mockResolvedValue(undefined),
    });
    await expect(checkProfileLock('/p', deps)).resolves.toBe(false);
  });
});

describe('launchProfileChrome', () => {
  let base: string;
  let profile: BrowserProfileLaunch;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-profile-'));
    profile = {
      id: 'work',
      userDataDir: path.join(base, 'browser-profiles', 'work'),
      allowDownloads: false,
      allowDocumentRequest: () => true,
    };
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('launches with the profile options and creates a private directory', async () => {
    const launch = jest.fn().mockResolvedValue({ port: 1, kill: jest.fn() });
    await launchProfileChrome(profile, ['--x'], launch, lockDeps());
    expect(launch).toHaveBeenCalledWith({
      userDataDir: profile.userDataDir,
      ignoreDefaultFlags: true,
      chromeFlags: ['--x'],
      port: 0,
    });
    if (process.platform !== 'win32') {
      expect(fs.statSync(profile.userDataDir).mode & 0o777).toBe(0o700);
    }
  });

  it.each([
    ['no preferences file', undefined, {}],
    [
      'stored preferences',
      '{"a":1,"net":{"b":2,"network_prediction_options":0}}',
      { a: 1, net: { b: 2 } },
    ],
    ['a file that is not JSON', 'not json', {}],
  ])(
    'turns page preloading off before the launch, with %s',
    async (_name, stored, kept: Record<string, unknown>) => {
      const directory = path.join(profile.userDataDir, 'Default');
      const file = path.join(directory, 'Preferences');
      if (stored !== undefined) {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(file, stored);
      }
      const launch = jest.fn(async () => {
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
          ...kept,
          net: {
            ...(kept['net'] as object | undefined),
            network_prediction_options: 2,
          },
        });
        return { port: 1, kill: jest.fn() };
      });
      await launchProfileChrome(profile, [], launch, lockDeps());
      expect(launch).toHaveBeenCalledTimes(1);
    },
  );

  it('passes chromePath only when it is set', async () => {
    const launch = jest.fn().mockResolvedValue({ port: 1, kill: jest.fn() });
    await launchProfileChrome(
      { ...profile, chromePath: '/opt/chrome' },
      [],
      launch,
      lockDeps(),
    );
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ chromePath: '/opt/chrome' }),
    );
  });

  it('empties the launcher log, so the port of the last run is not reused', async () => {
    fs.mkdirSync(profile.userDataDir, { recursive: true });
    const log = path.join(profile.userDataDir, 'chrome-err.log');
    fs.writeFileSync(log, 'DevTools listening on ws://127.0.0.1:4444/x\n');
    const launch = jest.fn(async () => {
      expect(fs.readFileSync(log, 'utf8')).toBe('');
      return { port: 1, kill: jest.fn() };
    });
    await launchProfileChrome(profile, [], launch, lockDeps());
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('does not launch when the profile is open', async () => {
    const launch = jest.fn();
    const result = launchProfileChrome(
      profile,
      [],
      launch,
      lockDeps({ readlink: jest.fn().mockResolvedValue('other-1') }),
    );
    await expect(result).rejects.toBeInstanceOf(BrowserProfileInUseError);
    await expect(result).rejects.toMatchObject({
      code: 'PROFILE_IN_USE',
      message:
        'Browser profile "work" is already open in another Chrome window. Close that window (or finish "Sign in to profile"), then try again.',
    });
    expect(launch).not.toHaveBeenCalled();
    expect(fs.existsSync(profile.userDataDir)).toBe(false);
  });
});

describe('sameProfileLaunch', () => {
  const profile: BrowserProfileLaunch = {
    id: 'a',
    userDataDir: '/a',
    allowDownloads: false,
    allowDocumentRequest: () => true,
  };

  it('ignores the callbacks and compares what the process depends on', () => {
    expect(sameProfileLaunch(undefined, undefined)).toBe(true);
    expect(sameProfileLaunch(profile, undefined)).toBe(false);
    expect(
      sameProfileLaunch(profile, {
        ...profile,
        allowDocumentRequest: () => false,
      }),
    ).toBe(true);
    for (const change of [
      { id: 'b' },
      { userDataDir: '/b' },
      { chromePath: '/c' },
      { allowDownloads: true },
      { downloadDir: '/d' },
    ]) {
      expect(sameProfileLaunch(profile, { ...profile, ...change })).toBe(false);
    }
  });
});

describe('closeProfileChrome', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function stubChrome() {
    const chromeProcess = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null as string | null,
    });
    const kill = jest.fn(() => {
      chromeProcess.emit('exit');
    });
    return { port: 1, process: chromeProcess, kill };
  }

  it('releases the launcher record only after the exit is confirmed', async () => {
    const chrome = stubChrome();
    const events: string[] = [];
    chrome.process.once('exit', () => events.push('exit'));
    chrome.kill.mockImplementation(() => {
      events.push('kill');
    });
    const closed = closeProfileChrome(chrome, async () => {
      events.push('request');
    });
    await jest.advanceTimersByTimeAsync(PROFILE_CLOSE_TIMEOUT_MS - 1);
    expect(events).toEqual(['request']);
    chrome.process.emit('exit');
    await closed;
    expect(events).toEqual(['request', 'exit', 'kill']);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('kills only after the time is over, also when the request fails', async () => {
    const chrome = stubChrome();
    const closed = closeProfileChrome(chrome, async () => {
      throw new Error('socket closed');
    });
    await jest.advanceTimersByTimeAsync(PROFILE_CLOSE_TIMEOUT_MS - 1);
    expect(chrome.kill).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await closed;
    expect(chrome.kill).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('only releases the record of a browser that already exited', async () => {
    const chrome = stubChrome();
    chrome.process.exitCode = 0;
    const request = jest.fn();
    await closeProfileChrome(chrome, request);
    expect(request).not.toHaveBeenCalled();
    expect(chrome.kill).toHaveBeenCalledTimes(1);
  });
});
