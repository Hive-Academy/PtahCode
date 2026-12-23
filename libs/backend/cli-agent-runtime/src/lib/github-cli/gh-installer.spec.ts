import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { GhInstaller } from './gh-installer';
import { GhExecutableResolver, GhUseLock } from './gh-executable-resolver';
import { ghEnvironment } from './gh-environment';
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
    resolver: { setManagedBlocked(blocked: boolean): void; invalidate(): void } = {
      setManagedBlocked: block,
      invalidate: jest.fn(),
    },
  ) =>
    new GhInstaller({
      paths: { root, bin, executable: live },
      platform,
      processes: { start, terminateAll: async () => 'confirmed' },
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
    expect(calls.filter(({ args }) => args[0] === '-tvf' || args[0] === '-xzOf')
      .map(({ env }) => env.PATH)).toEqual(['/usr/bin:/bin', '/usr/bin:/bin']);
    expect(calls.find(({ args }) => args[0] === '--version')?.env.PATH)
      .toBe(probePath);
  });
  it('removes its partial backup after a copy write error and permits retry and boot recovery', async () => {
    put(live, old);
    const write = fs.writeSync;
    const spy = jest.spyOn(fs, 'writeSync').mockImplementation((...args: Parameters<typeof fs.writeSync>) => {
      if (fs.existsSync(backup) && fs.fstatSync(args[0]).ino === fs.statSync(backup).ino) {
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
  it.each(['partial', ''])('quarantines a %j backup after power loss when live matches prior', async (partial) => {
    put(live, old);
    mark();
    put(backup, partial);
    expect(await installer.recoverAtBoot(signal())).toBe('previous');
    expect(fs.readFileSync(live)).toEqual(old);
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.existsSync(backup)).toBe(false);
    const rejected = fs.readdirSync(root).find((name) => name.startsWith('gh-rejected-'));
    expect(rejected).toBeDefined();
    expect(fs.readFileSync(join(root, rejected as string), 'utf8')).toBe(partial);
  });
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
    version = (path) => {
      if (path === live) stop = async () => 'unconfirmed';
      return catalog.GH_VERSION;
    };
    expect(await installer.install(signal())).toBe('stop-failed');
    expect(fs.existsSync(marker)).toBe(true);
    expect(release).not.toHaveBeenCalled();
    expect(block).toHaveBeenLastCalledWith(true);
    stop = async () => 'confirmed';
    expect(await installer.retryStop()).toBe(true);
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
    append.mockImplementation((dirs: string[]) => { process.env['PATH'] += ':' + dirs[0]; });
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(Error(), { code: 'EBUSY' });
    });
    const resolver = new GhExecutableResolver({
      processes: { start, terminateAll: async () => 'confirmed' },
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
      expect(await resolver.resolve({ signal: signal() })).toMatchObject({ path: live });
      expect(process.env['PATH']?.split(':')).toContain(bin);
      expect(start.mock.calls.some(([options]) => options.path === live && options.args[0] === '--version')).toBe(true);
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
});
