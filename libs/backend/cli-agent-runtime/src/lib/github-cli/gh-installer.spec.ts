import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import { GhInstaller } from './gh-installer';
import { GhExecutableResolver, GhUseLock } from './gh-executable-resolver';
import { ghEnvironment } from './gh-environment';
import { GhProcess } from './gh-process';
import * as catalog from './gh-release-catalog';
import * as pathChecks from './gh-paths';
import type { GhProcessPort, OwnedProcess } from './github-ports';

const signal = () => new AbortController().signal;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const old = Buffer.from('previous native fixture');
const next = Buffer.from('new native fixture');
const archive = Buffer.from('archive');
const release = catalog.ghRelease('linux', 'x64');
if (!release) throw new Error('Missing Linux fixture release');
const asset = {
  ...release,
  bytes: archive.length,
  sha256: hash(archive),
};
async function* bytes(data: Buffer) {
  yield data;
}

describe('GhInstaller', () => {
  let root: string;
  let bin: string;
  let live: string;
  let backup: string;
  let marker: string;
  let block: jest.Mock;
  let append: jest.Mock;
  let version: (path: string) => string;
  let listing: string;
  let payload: Buffer;
  let stop: OwnedProcess['stop'];
  let start: jest.MockedFunction<GhProcessPort['start']>;
  let release: jest.Mock;
  let operationActive: jest.Mock;
  let installer: GhInstaller;
  let platform: NodeJS.Platform;
  const put = (path: string, data: Buffer | string) =>
    fs.writeFileSync(path, data, { mode: 0o700 });
  const mark = (prior: string | null = hash(old)) =>
    put(marker, JSON.stringify({ next: hash(next), prior }));
  const make = (
    resolver: {
      setManagedBlocked(blocked: boolean): void;
      invalidate(): void;
    } = {
      setManagedBlocked: block,
      invalidate: jest.fn(),
    },
    processes: GhProcessPort = {
      start,
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    },
  ) =>
    new GhInstaller({
      paths: { root, bin, executable: live },
      platform,
      processes,
      lock: {
        acquireExclusive: async () => ({ release }),
        acquireShared: () => {
          throw Error('nested lease');
        },
      },
      resolver,
      addPath: append,
      operationActive,
      request: { request: async () => ({ status: 200, body: bytes(payload) }) },
    });
  beforeEach(() => {
    root = fs.mkdtempSync(join(tmpdir(), 'gh-install-'));
    bin = join(root, 'bin');
    fs.mkdirSync(bin, { mode: 0o700 });
    live = join(bin, 'gh');
    backup = join(root, 'gh.previous');
    marker = join(root, 'gh.pending');
    append = jest.fn();
    block = jest.fn();
    release = jest.fn();
    operationActive = jest.fn(() => false);
    platform = 'linux';
    payload = archive;
    listing = '-rwx------ owner ' + asset.member;
    version = (path) =>
      fs.readFileSync(path).equals(old) ? '2.70.0' : catalog.GH_VERSION;
    stop = async () => 'confirmed';
    jest.spyOn(catalog, 'ghRelease').mockReturnValue(asset);
    jest.spyOn(pathChecks, 'executableGuard').mockReturnValue({});
    start = jest.fn(({ args, path }) => {
      const output =
        args[0] === '-tvf'
          ? Buffer.from(listing)
          : basename(path) === 'tar'
            ? next
            : Buffer.from(
                path.endsWith('codesign') ? '' : 'gh version ' + version(path),
              );
      return {
        stdout: bytes(output),
        stderr: bytes(Buffer.from('private fixture')),
        end: Promise.resolve({
          kind: 'closed' as const,
          code: path.endsWith('codesign') ? 1 : 0,
        }),
        stop: () => stop(),
      };
    });
    installer = make();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('installs first copy and appends the bin only after the live probe', async () => {
    expect(await installer.install(signal())).toBe('installed');
    expect(fs.readFileSync(live)).toEqual(next);
    expect(fs.existsSync(marker)).toBe(false);
    expect(append).toHaveBeenCalledWith([bin]);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('uses a fixed tar PATH while retaining the gh probe environment', async () => {
    const probePath = ghEnvironment(undefined, platform).PATH;
    expect(await installer.install(signal())).toBe('installed');
    const calls = start.mock.calls.map(([options]) => options);
    expect(
      calls
        .filter(({ args }) => args[0] === '-tvf' || args[0] === '-xzOf')
        .map(({ env }) => env.PATH),
    ).toEqual(['/usr/bin:/bin', '/usr/bin:/bin']);
    expect(calls.find(({ args }) => args[0] === '--version')?.env.PATH).toBe(
      probePath,
    );
  });
  it('removes its partial backup after a copy write error and permits retry and boot recovery', async () => {
    put(live, old);
    const write = fs.writeSync;
    const spy = jest
      .spyOn(fs, 'writeSync')
      .mockImplementation((...args: Parameters<typeof fs.writeSync>) => {
        if (
          fs.existsSync(backup) &&
          fs.fstatSync(args[0]).ino === fs.statSync(backup).ino
        ) {
          write(args[0], Buffer.from('part'));
          throw Object.assign(new Error('full'), { code: 'ENOSPC' });
        }
        return Reflect.apply(write, fs, args) as number;
      });
    expect(await installer.install(signal())).toBe('policy-blocked');
    spy.mockRestore();
    expect(fs.readFileSync(live)).toEqual(old);
    expect(fs.existsSync(backup)).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
    expect(block).toHaveBeenLastCalledWith(false);
    expect(await installer.recoverAtBoot(signal())).toBe('previous');
    expect(await installer.install(signal())).toBe('installed');
    expect(await installer.recoverAtBoot(signal())).toBe('pinned');
  });
  it.each(['partial', ''])(
    'quarantines a %j backup after power loss when live matches prior',
    async (partial) => {
      put(live, old);
      mark();
      put(backup, partial);
      expect(await installer.recoverAtBoot(signal())).toBe('previous');
      expect(fs.readFileSync(live)).toEqual(old);
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.existsSync(backup)).toBe(false);
      const rejected = fs
        .readdirSync(root)
        .find((name) => name.startsWith('gh-rejected-'));
      expect(rejected).toBeDefined();
      expect(fs.readFileSync(join(root, rejected as string), 'utf8')).toBe(
        partial,
      );
    },
  );
  it('blocks a partial backup when live does not match the prior hash', async () => {
    put(live, next);
    mark();
    put(backup, 'partial');
    expect(await installer.recoverAtBoot(signal())).toBe('policy-blocked');
    expect(fs.readFileSync(backup, 'utf8')).toBe('partial');
    expect(fs.existsSync(marker)).toBe(true);
    expect(block).toHaveBeenLastCalledWith(true);
  });
  it.each([Buffer.from('bad'), Buffer.from('invalid')])(
    'rejects wrong size or digest before tar',
    async (bad) => {
      payload = bad;
      expect(await installer.install(signal())).toBe('integrity');
      expect(start).not.toHaveBeenCalled();
    },
  );
  it.each(['', 'lrwx------ owner link -> target'])(
    'rejects missing or linked archive member',
    async (member) => {
      listing = member;
      expect(await installer.install(signal())).toBe('extract');
      expect(fs.existsSync(live)).toBe(false);
    },
  );
  it('refuses an unavailable tar', async () => {
    jest.spyOn(fs, 'accessSync').mockImplementation(() => {
      throw Error();
    });
    expect(await installer.install(signal())).toBe('extract');
  });
  it('refuses a failed macOS signature', async () => {
    platform = 'darwin';
    installer = make();
    expect(await installer.install(signal())).toBe('integrity');
  });
  it('rejects a staged version difference', async () => {
    version = () => '2.0.0';
    expect(await installer.install(signal())).toBe('integrity');
  });
  it('rejects an install during a repository operation', async () => {
    operationActive.mockReturnValue(true);
    expect(await installer.install(signal())).toBe('busy');
    expect(start).not.toHaveBeenCalled();
  });
  it('retains scratch and slot until an explicit stop confirms', async () => {
    stop = async () => 'unconfirmed';
    expect(await installer.install(signal())).toBe('stop-failed');
    expect(await installer.install(signal())).toBe('busy');
    expect(
      fs.readdirSync(root).some((entry) => entry.startsWith('download-')),
    ).toBe(true);
    stop = async () => 'confirmed';
    expect(await installer.retryStop()).toBe(true);
    expect(fs.readdirSync(root)).toEqual(['bin']);
  });
  it('keeps the exclusive lease and pending evidence after an unconfirmed live probe', async () => {
    let tripped = false;
    version = (path) => {
      if (!tripped && path === live) {
        tripped = true;
        stop = async () => 'unconfirmed';
      }
      return catalog.GH_VERSION;
    };
    expect(await installer.install(signal())).toBe('stop-failed');
    expect(fs.existsSync(marker)).toBe(true);
    expect(release).not.toHaveBeenCalled();
    expect(block).toHaveBeenLastCalledWith(true);
    stop = async () => 'confirmed';
    expect(await installer.retryStop()).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);
    expect(block).toHaveBeenLastCalledWith(false);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('preserves a partial pending marker and refuses PATH publication', async () => {
    put(marker, '{');
    put(live, old);
    expect(await installer.recoverAtBoot(signal())).toBe('policy-blocked');
    expect(fs.readFileSync(marker, 'utf8')).toBe('{');
    expect(append).not.toHaveBeenCalled();
  });
  it('restores the verified backup after a bad last probe', async () => {
    put(live, old);
    version = (path) =>
      path === live && fs.readFileSync(path).equals(next)
        ? '0.0.0'
        : fs.readFileSync(path).equals(old)
          ? '2.70.0'
          : catalog.GH_VERSION;
    expect(await installer.install(signal())).toBe('not-found-after-install');
    expect(fs.readFileSync(live)).toEqual(old);
    expect(fs.existsSync(backup)).toBe(false);
  });
  it('isolates a rejected first install and returns failure', async () => {
    version = (path) => (path === live ? '0.0.0' : catalog.GH_VERSION);
    expect(await installer.install(signal())).toBe('not-found-after-install');
    expect(fs.existsSync(live)).toBe(false);
    expect(
      fs.readdirSync(root).some((name) => name.startsWith('gh-rejected-')),
    ).toBe(true);
  });
  it('republishes the old binary after a sharing violation', async () => {
    put(live, old);
    const originalPath = process.env['PATH'];
    process.env['PATH'] = '/usr/bin';
    append.mockImplementation((dirs: string[]) => {
      process.env['PATH'] += ':' + dirs[0];
    });
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(Error(), { code: 'EBUSY' });
    });
    const resolver = new GhExecutableResolver({
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock: new GhUseLock(),
      cwd: root,
      env: { PATH: '' },
      managedPath: live,
      platform,
    });
    const setBlocked = jest.spyOn(resolver, 'setManagedBlocked');
    try {
      expect(await make(resolver).install(signal())).toBe('policy-blocked');
      expect(fs.readFileSync(live)).toEqual(old);
      expect(fs.existsSync(backup)).toBe(false);
      expect(setBlocked).toHaveBeenLastCalledWith(false);
      expect(await resolver.resolve({ signal: signal() })).toMatchObject({
        path: live,
      });
      expect(process.env['PATH']?.split(':')).toContain(bin);
      expect(
        start.mock.calls.some(
          ([options]) =>
            options.path === live && options.args[0] === '--version',
        ),
      ).toBe(true);
    } finally {
      process.env['PATH'] = originalPath;
    }
  });
  it.each([
    'hard link',
    'symlink',
    'junction',
    'backup collision',
    'wrong owner',
  ])('blocks unsafe %s', async (hazard) => {
    put(live, old);
    if (hazard === 'hard link') fs.linkSync(live, join(root, 'alias'));
    if (hazard === 'symlink') fs.symlinkSync(live, backup);
    if (hazard === 'junction') {
      fs.renameSync(bin, bin + '-real');
      fs.symlinkSync(bin + '-real', bin, 'junction');
    }
    if (hazard === 'backup collision') put(backup, old);
    if (hazard === 'wrong owner')
      jest.spyOn(process, 'getuid').mockReturnValue(12345678);
    expect(await installer.recoverAtBoot(signal())).toBe('policy-blocked');
    expect(block).toHaveBeenLastCalledWith(true);
    expect(append).not.toHaveBeenCalled();
  });
  it.each([
    'before marker',
    'after marker',
    'after backup',
    'after replacement',
    'after redundant backup removal',
    'after marker removal',
    'first install marker',
    'after restore',
  ])('recovers after interruption %s', async (stage) => {
    const pinned = [
      'after replacement',
      'after redundant backup removal',
      'after marker removal',
    ].includes(stage);
    if (stage !== 'first install marker') put(live, pinned ? next : old);
    if (!['before marker', 'after marker removal'].includes(stage))
      mark(stage === 'first install marker' ? null : hash(old));
    if (['after backup', 'after replacement'].includes(stage)) put(backup, old);
    expect(await installer.recoverAtBoot(signal())).toBe(
      pinned
        ? 'pinned'
        : stage === 'first install marker'
          ? 'absent'
          : 'previous',
    );
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.existsSync(backup)).toBe(false);
  });
  it('retains backup after failed restore and retries on restart', async () => {
    mark();
    put(live, next);
    put(backup, old);
    version = () => '0.0.0';
    const rename = jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Error();
    });
    expect(await installer.recoverAtBoot(signal())).toBe('policy-blocked');
    expect(fs.readFileSync(backup)).toEqual(old);
    expect(block).toHaveBeenLastCalledWith(true);
    rename.mockRestore();
    expect(await make().recoverAtBoot(signal())).toBe('previous');
    expect(fs.readFileSync(live)).toEqual(old);
  });
  it('preserves restored bytes and blocks when the restored probe fails', async () => {
    mark();
    put(live, next);
    put(backup, old);
    version = (path) =>
      fs.readFileSync(path).equals(old) ? 'invalid' : '0.0.0';
    expect(await installer.recoverAtBoot(signal())).toBe(
      'not-found-after-install',
    );
    expect(fs.readFileSync(live)).toEqual(old);
    expect(fs.existsSync(marker)).toBe(true);
    expect(block).toHaveBeenLastCalledWith(true);
  });
  it('recovers the old working copy inside retryStop before freeing the slot', async () => {
    put(live, old);
    const originalPath = process.env['PATH'];
    process.env['PATH'] = '/usr/bin';
    append.mockImplementation((dirs: string[]) => {
      process.env['PATH'] += ':' + dirs[0];
    });
    const lock = new GhUseLock();
    const resolver = new GhExecutableResolver({
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      cwd: root,
      env: { PATH: '' },
      managedPath: live,
      platform,
    });
    const setBlocked = jest.spyOn(resolver, 'setManagedBlocked');
    const local = new GhInstaller({
      paths: { root, bin, executable: live },
      platform,
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      resolver,
      addPath: append,
      operationActive,
      request: { request: async () => ({ status: 200, body: bytes(payload) }) },
    });
    stop = async () => 'unconfirmed';
    expect(await local.install(signal())).toBe('stop-failed');
    expect(setBlocked).toHaveBeenLastCalledWith(true);
    expect(process.env['PATH']?.split(':')).not.toContain(bin);

    let busyDuringRecovery: string | undefined;
    let probeStarted!: () => void;
    const startedProbe = new Promise<void>((resolve) => {
      probeStarted = resolve;
    });
    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    start.mockImplementationOnce(({ path }) => {
      probeStarted();
      const output = Buffer.from('gh version ' + version(path));
      return {
        stdout: (async function* () {
          await probeGate;
          yield output;
        })(),
        stderr: bytes(Buffer.from('')),
        end: probeGate.then(() => ({ kind: 'closed' as const, code: 0 })),
        stop: () => stop(),
      };
    });
    stop = async () => 'confirmed';
    try {
      const retrying = local.retryStop();
      await startedProbe;
      busyDuringRecovery = await local.install(signal());
      releaseProbe();
      expect(busyDuringRecovery).toBe('busy');
      expect(await retrying).toBe(true);
      expect(setBlocked).toHaveBeenLastCalledWith(false);
      expect(process.env['PATH']?.split(':')).toContain(bin);
      expect(await resolver.resolve({ signal: signal() })).toMatchObject({
        kind: 'ready',
        path: live,
      });
      expect(await local.install(signal())).toBe('installed');
    } finally {
      process.env['PATH'] = originalPath;
    }
  });
  it('handles retained boot recovery stops and secondary unconfirmed stops without deadlock', async () => {
    put(live, next);
    put(backup, old);
    mark();
    const lock = new GhUseLock();
    const resolver = new GhExecutableResolver({
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      cwd: root,
      env: { PATH: '' },
      managedPath: live,
      platform,
    });
    const setBlocked = jest.spyOn(resolver, 'setManagedBlocked');
    const local = new GhInstaller({
      paths: { root, bin, executable: live },
      platform,
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      resolver,
      addPath: append,
      operationActive,
      request: { request: async () => ({ status: 200, body: bytes(payload) }) },
    });
    stop = async () => 'unconfirmed';
    expect(await local.recoverAtBoot(signal())).toBe('stop-failed');
    expect(setBlocked).toHaveBeenLastCalledWith(true);

    let stops = 0;
    stop = async () => (++stops === 1 ? 'confirmed' : 'unconfirmed');
    expect(await local.retryStop()).toBe(false);
    expect(await local.recoverAtBoot(signal())).toBe('busy');
    expect(setBlocked).toHaveBeenLastCalledWith(true);

    stop = async () => 'confirmed';
    expect(await local.retryStop()).toBe(true);
    expect(setBlocked).toHaveBeenLastCalledWith(false);
    expect(fs.existsSync(marker)).toBe(false);
    expect(await local.recoverAtBoot(signal())).toBe('pinned');
  });
  it('keeps a new copy and its marker when the host refuses to start the recovery probe', async () => {
    let probes = 0;
    version = (path) => {
      if (path === live && ++probes === 1) stop = async () => 'unconfirmed';
      return catalog.GH_VERSION;
    };
    expect(await installer.install(signal())).toBe('stop-failed');
    stop = async () => 'confirmed';
    const launch = start.getMockImplementation();
    if (!launch) throw new Error('Expected the start fixture');
    start.mockImplementation(() => ({
      stdout: bytes(Buffer.alloc(0)),
      stderr: bytes(Buffer.alloc(0)),
      end: Promise.resolve({
        kind: 'not-started' as const,
        errorCode: 'ECANCELED',
      }),
      stop: async () => 'confirmed',
    }));
    expect(await installer.retryStop()).toBe(true);
    expect(fs.readFileSync(live)).toEqual(next);
    expect(fs.existsSync(marker)).toBe(true);
    expect(block).toHaveBeenLastCalledWith(true);

    start.mockImplementation(launch);
    expect(await make().recoverAtBoot(signal())).toBe('pinned');
    expect(fs.existsSync(marker)).toBe(false);
    expect(block).toHaveBeenLastCalledWith(false);
  });
  it.each([
    { kind: 'closed' as const, code: null },
    { kind: 'not-started' as const, errorCode: 'EMFILE' },
    { kind: 'not-started' as const, errorCode: 'ETXTBSY' },
  ])(
    'retains first installs and updates when a recovery probe has no exit code: %j',
    async (end) => {
      const launch = start.getMockImplementation();
      if (!launch) throw new Error('Expected the start fixture');
      for (const updating of [false, true]) {
        put(live, next);
        if (updating) put(backup, old);
        mark(updating ? hash(old) : null);
        const pending = fs.readFileSync(marker);
        start.mockImplementation(() => ({
          stdout: bytes(Buffer.alloc(0)),
          stderr: bytes(Buffer.alloc(0)),
          end: Promise.resolve(end),
          stop: async () => 'confirmed',
        }));
        expect(await make().recoverAtBoot(signal())).toBe(
          'not-found-after-install',
        );
        expect(fs.readFileSync(live)).toEqual(next);
        expect(fs.readFileSync(marker)).toEqual(pending);
        expect(fs.existsSync(backup)).toBe(updating);
        expect(block).toHaveBeenLastCalledWith(true);
        expect(append).not.toHaveBeenCalled();
        expect(
          fs.readdirSync(root).some((name) => name.startsWith('gh-rejected-')),
        ).toBe(false);

        start.mockImplementation(launch);
        expect(await make().recoverAtBoot(signal())).toBe('pinned');
        expect(fs.readFileSync(live)).toEqual(next);
        expect(fs.existsSync(marker)).toBe(false);
        expect(fs.existsSync(backup)).toBe(false);
        expect(block).toHaveBeenLastCalledWith(false);
        append.mockClear();
      }
    },
  );

  describe('a pending copy that gives no exit code', () => {
    type End = Awaited<OwnedProcess['end']>;
    const rejected = () =>
      fs.readdirSync(root).filter((name) => name.startsWith('gh-rejected-'));
    const pend = (updating: boolean, pending = next) => {
      put(live, pending);
      if (updating) put(backup, old);
      put(
        marker,
        JSON.stringify({
          next: hash(pending),
          prior: updating ? hash(old) : null,
        }),
      );
    };
    /** Each start of the present live file ends with `end`. A replaced file runs. */
    const breakLive = (end: End | 'hangs') => {
      const { ino } = fs.statSync(live);
      const launch = start.getMockImplementation();
      if (!launch) throw new Error('Expected the start fixture');
      const evidence: { marker: boolean; backup: boolean }[] = [];
      start.mockImplementation((options) => {
        if (options.path !== live) return launch(options);
        if (fs.statSync(live).ino !== ino) {
          evidence.push({
            marker: fs.existsSync(marker),
            backup: fs.existsSync(backup),
          });
          return launch(options);
        }
        if (end !== 'hangs')
          return {
            stdout: bytes(Buffer.alloc(0)),
            stderr: bytes(Buffer.alloc(0)),
            end: Promise.resolve(end),
            stop: () => stop(),
          };
        let close!: (value: End) => void;
        const ended = new Promise<End>((resolve) => (close = resolve));
        // The time limit starts in the same turn as the process.
        queueMicrotask(() => jest.advanceTimersByTime(60_000));
        return {
          stdout: (async function* () {
            await ended;
            yield Buffer.alloc(0);
          })(),
          stderr: bytes(Buffer.alloc(0)),
          end: ended,
          stop: async () => {
            const result = await stop();
            if (result === 'confirmed')
              close({ kind: 'closed', code: 1, hostStopped: true });
            return result;
          },
        };
      });
      return { evidence, ino };
    };
    const limitOnly = () =>
      jest.useFakeTimers({
        doNotFake: [
          'Date',
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
        ],
      });
    afterEach(() => jest.useRealTimers());

    const ends: [string, End | 'hangs'][] = [
      ['a null code', { kind: 'closed', code: null }],
      ['a start failure', { kind: 'not-started', errorCode: 'EACCES' }],
      ['the time limit', 'hangs'],
    ];
    const cases = ends.flatMap(([name, end]) => [
      { name, end, kind: 'first install', updating: false },
      { name, end, kind: 'update', updating: true },
    ]);

    it.each(cases)(
      'keeps marker and file at boot, then install repairs it: $kind with $name',
      async ({ end, updating }) => {
        limitOnly();
        pend(updating);
        const { evidence, ino } = breakLive(end);
        expect(await make().recoverAtBoot(signal())).toBe(
          'not-found-after-install',
        );
        expect(fs.statSync(live).ino).toBe(ino);
        expect(fs.existsSync(marker)).toBe(true);
        expect(fs.existsSync(backup)).toBe(updating);
        expect(block).toHaveBeenLastCalledWith(true);

        expect(await make().install(signal())).toBe('installed');
        expect(fs.statSync(live).ino).not.toBe(ino);
        expect(fs.readFileSync(live)).toEqual(next);
        // The old version stays available until the new copy passes.
        expect(evidence).toEqual([{ marker: true, backup: updating }]);
        expect(fs.existsSync(marker)).toBe(false);
        expect(fs.existsSync(backup)).toBe(false);
        expect(rejected()).toEqual([]);
        expect(block).toHaveBeenLastCalledWith(false);
        expect(append).toHaveBeenCalledWith([bin]);
        expect(await make().recoverAtBoot(signal())).toBe('pinned');
      },
    );
    it.each([false, true])(
      'restores the earlier state when the replacement reports a wrong version (update: %s)',
      async (updating) => {
        pend(updating);
        breakLive({ kind: 'closed', code: null });
        version = (path) =>
          fs.readFileSync(path).equals(old)
            ? '2.70.0'
            : path === live
              ? '0.0.0'
              : catalog.GH_VERSION;
        expect(await make().install(signal())).toBe('not-found-after-install');
        expect(fs.existsSync(live)).toBe(updating);
        if (updating) expect(fs.readFileSync(live)).toEqual(old);
        expect(fs.existsSync(marker)).toBe(false);
      },
    );
    it('keeps the backup and marker when the replacement also gives no exit code', async () => {
      pend(true);
      const launch = start.getMockImplementation();
      if (!launch) throw new Error('Expected the start fixture');
      start.mockImplementation((options) => ({
        ...launch(options),
        ...(options.path === live && {
          end: Promise.resolve<End>({ kind: 'closed', code: null }),
        }),
      }));
      expect(await make().install(signal())).toBe('not-found-after-install');
      expect(fs.readFileSync(live)).toEqual(next);
      expect(fs.readFileSync(backup)).toEqual(old);
      expect(fs.existsSync(marker)).toBe(true);
      expect(block).toHaveBeenLastCalledWith(true);
      start.mockImplementation(launch);
      expect(await make().recoverAtBoot(signal())).toBe('pinned');
    });
    it.each([false, true])(
      'installs another release over the pending one (update: %s)',
      async (updating) => {
        pend(updating, Buffer.from('earlier release fixture'));
        breakLive({ kind: 'closed', code: null });
        expect(await make().install(signal())).toBe('installed');
        expect(fs.readFileSync(live)).toEqual(next);
        expect(fs.existsSync(marker)).toBe(false);
        expect(fs.existsSync(backup)).toBe(false);
      },
    );
    it('never replaces a live file with a hash that the marker does not name', async () => {
      pend(true);
      put(live, 'foreign');
      breakLive({ kind: 'closed', code: null });
      expect(await make().install(signal())).toBe('policy-blocked');
      expect(fs.readFileSync(live, 'utf8')).toBe('foreign');
      expect(fs.existsSync(marker)).toBe(true);
    });
    it('does not replace the file after the user cancels', async () => {
      pend(true);
      const controller = new AbortController();
      const { ino } = breakLive({ kind: 'closed', code: null });
      stop = async () => {
        if (start.mock.lastCall?.[0].path === live) controller.abort();
        return 'confirmed';
      };
      expect(await make().install(controller.signal)).toBe('cancelled');
      expect(fs.statSync(live).ino).toBe(ino);
      expect(fs.existsSync(marker)).toBe(true);
      expect(fs.existsSync(backup)).toBe(true);
    });
    it('ends as stop-failed without a replacement when the stop is not confirmed', async () => {
      limitOnly();
      pend(true);
      const { ino } = breakLive('hangs');
      stop = async () =>
        start.mock.lastCall?.[0].path === live ? 'unconfirmed' : 'confirmed';
      expect(await make().install(signal())).toBe('stop-failed');
      expect(fs.statSync(live).ino).toBe(ino);
      expect(fs.existsSync(marker)).toBe(true);
      expect(fs.existsSync(backup)).toBe(true);
    });

    describe('with the real process owner and exit code 1', () => {
      /** The first start of the new live file ends with code 1, after a quit or by itself. */
      const owner = (quit: boolean) => {
        const children = new Map<number, () => void>();
        let pid = 1000;
        let probes = 0;
        const processes: GhProcess = new GhProcess(
          {
            spawnProcess: ({ command, args }) => {
              const id = ++pid;
              const stdout = new PassThrough();
              const stderr = new PassThrough();
              const child = Object.assign(new EventEmitter(), {
                whenSpawned: Promise.resolve<number | null>(id),
                pid: id,
                killed: false,
                exitCode: null,
                kill: () => false,
                stdin: new PassThrough(),
                stdout,
                stderr,
              }) satisfies SpawnedProcessHandle;
              const finish = (code: number, output: string | Buffer = '') => {
                stdout.end(output);
                stderr.end();
                child.emit('exit', code);
                child.emit('close', code);
              };
              children.set(id, () => finish(1));
              const failing =
                command === live &&
                fs.readFileSync(live).equals(next) &&
                ++probes === 1;
              setImmediate(() => {
                if (failing && quit) void processes.terminateAll();
                else if (failing) finish(1);
                else if (args[0] === '-tvf') finish(0, listing);
                else if (basename(command) === 'tar') finish(0, next);
                else finish(0, 'gh version ' + version(command));
              });
              return child;
            },
          },
          {
            platform: 'linux',
            lock: { retain: () => ({ release: jest.fn() }) },
            // `taskkill /F` ends the child with code 1.
            killTree: async (id) => children.get(id)?.(),
            groupAbsent: () => true,
          },
        );
        return make(undefined, processes);
      };

      it.each([false, true])(
        'keeps the new copy when a quit stops its last probe (update: %s)',
        async (updating) => {
          if (updating) put(live, old);
          expect(await owner(true).install(signal())).toBe(
            'not-found-after-install',
          );
          expect(fs.readFileSync(live)).toEqual(next);
          expect(fs.existsSync(marker)).toBe(true);
          expect(fs.existsSync(backup)).toBe(updating);
          expect(rejected()).toEqual([]);
          expect(block).toHaveBeenLastCalledWith(true);

          expect(await make().recoverAtBoot(signal())).toBe('pinned');
          expect(fs.existsSync(marker)).toBe(false);
          expect(fs.existsSync(backup)).toBe(false);
          expect(block).toHaveBeenLastCalledWith(false);
        },
      );
      it('does not replace the live file when a quit stops the recovery inside install', async () => {
        pend(true);
        const { ino } = fs.statSync(live);
        expect(await owner(true).install(signal())).toBe(
          'not-found-after-install',
        );
        expect(fs.statSync(live).ino).toBe(ino);
        expect(fs.existsSync(marker)).toBe(true);
        expect(fs.existsSync(backup)).toBe(true);
        expect(await make().recoverAtBoot(signal())).toBe('pinned');
      });
      it.each([false, true])(
        'rejects the new copy when it ends with code 1 by itself (update: %s)',
        async (updating) => {
          if (updating) put(live, old);
          expect(await owner(false).install(signal())).toBe(
            'not-found-after-install',
          );
          expect(fs.existsSync(live)).toBe(updating);
          if (updating) expect(fs.readFileSync(live)).toEqual(old);
          else expect(rejected()).toHaveLength(1);
          expect(fs.existsSync(marker)).toBe(false);
          expect(fs.existsSync(backup)).toBe(false);
          expect(block).toHaveBeenLastCalledWith(false);
        },
      );
    });
  });

  it('keeps managed blocked when retryStop recovery hits an uncertain file state', async () => {
    put(live, old);
    stop = async () => 'unconfirmed';
    expect(await installer.install(signal())).toBe('stop-failed');
    put(backup, 'partial');
    stop = async () => 'confirmed';
    expect(await installer.retryStop()).toBe(true);
    expect(block).toHaveBeenLastCalledWith(true);
    expect(append).not.toHaveBeenCalled();
    expect(await installer.recoverAtBoot(signal())).toBe('policy-blocked');
  });
  it.each([
    'open-archive',
    'open-marker',
    'write-marker',
    'fsync-temp',
    'fsync-marker',
  ] as const)(
    'keeps the old copy usable and cleans up on ENOSPC at %s',
    async (stage) => {
      put(live, old);
      const originalPath = process.env['PATH'];
      process.env['PATH'] = '/usr/bin:' + bin;
      append.mockImplementation((dirs: string[]) => {
        if (!process.env['PATH']?.split(':').includes(dirs[0])) {
          process.env['PATH'] += ':' + dirs[0];
        }
      });
      const fullError = () =>
        Object.assign(new Error('full'), { code: 'ENOSPC' });
      const openPromises = fs.promises.open;
      const openSync = fs.openSync;
      const writeSync = fs.writeSync;
      const fsyncSync = fs.fsyncSync;
      let markerFd: number | undefined;
      let tempFd: number | undefined;
      const openPromisesSpy = jest
        .spyOn(fs.promises, 'open')
        .mockImplementation((...args: Parameters<typeof fs.promises.open>) => {
          if (stage === 'open-archive') {
            return Promise.reject(fullError());
          }
          return Reflect.apply(openPromises, fs.promises, args) as ReturnType<
            typeof fs.promises.open
          >;
        });
      const openSyncSpy = jest
        .spyOn(fs, 'openSync')
        .mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          if (stage === 'open-marker' && args[0] === marker) {
            throw fullError();
          }
          const fd = Reflect.apply(openSync, fs, args) as number;
          if (args[0] === marker) markerFd = fd;
          if (
            typeof args[0] === 'string' &&
            args[0].startsWith(join(bin, 'gh-'))
          ) {
            tempFd = fd;
          }
          return fd;
        });
      const writeSyncSpy = jest
        .spyOn(fs, 'writeSync')
        .mockImplementation((...args: Parameters<typeof fs.writeSync>) => {
          if (stage === 'write-marker' && args[0] === markerFd) {
            writeSync(args[0], Buffer.from('{'));
            throw fullError();
          }
          return Reflect.apply(writeSync, fs, args) as number;
        });
      const fsyncSyncSpy = jest
        .spyOn(fs, 'fsyncSync')
        .mockImplementation((...args: Parameters<typeof fs.fsyncSync>) => {
          if (
            (stage === 'fsync-marker' && args[0] === markerFd) ||
            (stage === 'fsync-temp' && args[0] === tempFd)
          ) {
            throw fullError();
          }
          return Reflect.apply(fsyncSync, fs, args);
        });
      try {
        expect(await installer.install(signal())).toBe('policy-blocked');
        openPromisesSpy.mockRestore();
        openSyncSpy.mockRestore();
        writeSyncSpy.mockRestore();
        fsyncSyncSpy.mockRestore();
        expect(fs.readFileSync(live)).toEqual(old);
        expect(fs.existsSync(marker)).toBe(false);
        expect(block).toHaveBeenLastCalledWith(false);
        expect(process.env['PATH']?.split(':')).toContain(bin);
        expect(await installer.recoverAtBoot(signal())).toBe('previous');
        expect(await installer.install(signal())).toBe('installed');
        expect(fs.readFileSync(live)).toEqual(next);
      } finally {
        process.env['PATH'] = originalPath;
      }
    },
  );
  it.each(['eexist', 'swapped-before-cleanup'] as const)(
    'preserves another run marker on %s failure',
    async (mode) => {
      put(live, old);
      const openSync = fs.openSync;
      const writeSync = fs.writeSync;
      const writeForeign = () => {
        const fd = openSync(marker, 'w', 0o700);
        try {
          writeSync(fd, Buffer.from('foreign'));
        } finally {
          fs.closeSync(fd);
        }
      };
      let markerFd: number | undefined;
      jest
        .spyOn(fs, 'openSync')
        .mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          if (mode === 'eexist' && args[0] === marker) {
            writeForeign();
            throw Object.assign(new Error('exists'), { code: 'EEXIST' });
          }
          const fd = Reflect.apply(openSync, fs, args) as number;
          if (args[0] === marker) markerFd = fd;
          return fd;
        });
      jest
        .spyOn(fs, 'writeSync')
        .mockImplementation((...args: Parameters<typeof fs.writeSync>) => {
          if (mode === 'swapped-before-cleanup' && args[0] === markerFd) {
            fs.unlinkSync(marker);
            writeForeign();
            throw Object.assign(new Error('full'), { code: 'ENOSPC' });
          }
          return Reflect.apply(writeSync, fs, args) as number;
        });
      expect(await installer.install(signal())).toBe('policy-blocked');
      expect(fs.readFileSync(marker, 'utf8')).toBe('foreign');
      expect(block).toHaveBeenLastCalledWith(true);
    },
  );
  it('bounds retryStop lock wait when a reader is retained and resumes recovery without re-killing the child', async () => {
    put(live, old);
    const originalPath = process.env['PATH'];
    process.env['PATH'] = '/usr/bin';
    append.mockImplementation((dirs: string[]) => {
      process.env['PATH'] += ':' + dirs[0];
    });
    const lock = new GhUseLock();
    const resolver = new GhExecutableResolver({
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      cwd: root,
      env: { PATH: '' },
      managedPath: live,
      platform,
    });
    const setBlocked = jest.spyOn(resolver, 'setManagedBlocked');
    const local = new GhInstaller({
      paths: { root, bin, executable: live },
      platform,
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      resolver,
      addPath: append,
      operationActive,
      request: { request: async () => ({ status: 200, body: bytes(payload) }) },
      lockTimeoutMs: 25,
    });
    let unconfirmedChildStops = 0;
    const baseStart = start.getMockImplementation();
    if (!baseStart) throw new Error('Missing base start implementation');
    start.mockImplementation((options) => {
      const handle = baseStart(options);
      if (options.args[0] === '-tvf') {
        return {
          ...handle,
          stop: async () => {
            unconfirmedChildStops++;
            return unconfirmedChildStops === 1 ? 'unconfirmed' : 'confirmed';
          },
        };
      }
      return handle;
    });
    const pin = lock.retain();
    try {
      expect(await local.install(signal())).toBe('stop-failed');
      expect(setBlocked).toHaveBeenLastCalledWith(true);

      const started = Date.now();
      expect(await local.retryStop()).toBe(false);
      expect(Date.now() - started).toBeLessThan(500);
      expect(unconfirmedChildStops).toBe(2);
      expect(setBlocked).toHaveBeenLastCalledWith(true);
      expect(await local.install(signal())).toBe('busy');

      pin.release();
      expect(await local.retryStop()).toBe(true);
      expect(unconfirmedChildStops).toBe(2);
      expect(setBlocked).toHaveBeenLastCalledWith(false);
      expect(fs.readFileSync(live)).toEqual(old);
      expect(process.env['PATH']?.split(':')).toContain(bin);
    } finally {
      pin.release();
      process.env['PATH'] = originalPath;
    }
  });
  it('shares the active retryStop promise and result across concurrent callers during recovery', async () => {
    put(live, old);
    stop = async () => 'unconfirmed';
    expect(await installer.install(signal())).toBe('stop-failed');

    let probeStarted!: () => void;
    const startedProbe = new Promise<void>((resolve) => {
      probeStarted = resolve;
    });
    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    start.mockImplementationOnce(({ path }) => {
      probeStarted();
      const output = Buffer.from('gh version ' + version(path));
      return {
        stdout: (async function* () {
          await probeGate;
          yield output;
        })(),
        stderr: bytes(Buffer.from('')),
        end: probeGate.then(() => ({ kind: 'closed' as const, code: 0 })),
        stop: () => stop(),
      };
    });
    stop = async () => 'confirmed';

    const first = installer.retryStop();
    await startedProbe;
    const second = installer.retryStop();
    expect(second).toBe(first);
    releaseProbe();
    expect(await Promise.all([first, second])).toEqual([true, true]);
  });
  it('removes a timed-out retryStop exclusive waiter from GhUseLock so later readers and writers succeed', async () => {
    put(live, old);
    const lock = new GhUseLock();
    const local = new GhInstaller({
      paths: { root, bin, executable: live },
      platform,
      processes: {
        start,
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
      lock,
      resolver: { setManagedBlocked: block, invalidate: jest.fn() },
      addPath: append,
      operationActive,
      request: { request: async () => ({ status: 200, body: bytes(payload) }) },
      lockTimeoutMs: 20,
    });
    stop = async () => 'unconfirmed';
    expect(await local.install(signal())).toBe('stop-failed');

    const pin = lock.retain();
    try {
      stop = async () => 'confirmed';
      expect(await local.retryStop()).toBe(false);

      const laterReader = await lock.acquireShared(signal());
      laterReader.release();

      pin.release();
      const laterWriter = await lock.acquireExclusive(signal());
      laterWriter.release();

      expect(await local.retryStop()).toBe(true);
    } finally {
      pin.release();
    }
  });
});
