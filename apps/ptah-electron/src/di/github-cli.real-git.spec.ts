import 'reflect-metadata';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhUseLock } from '@ptah-extension/cli-agent-runtime';
import type * as Runtime from '@ptah-extension/cli-agent-runtime';
import { launchGuardRefusal } from '@ptah-extension/platform-core';

// `typeof import(...)` of a library file would mark the library as lazy-loaded for lint.
const { executableGuard, ghPaths } = jest.requireActual<{
  executableGuard: typeof Runtime.executableGuard;
  ghPaths: typeof Runtime.ghPaths;
}>('../../../../libs/backend/cli-agent-runtime/src/lib/github-cli/gh-paths');
const { GhInstaller } = jest.requireActual<{
  GhInstaller: typeof Runtime.GhInstaller;
}>(
  '../../../../libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer',
);
const catalog = jest.requireActual<{
  ghRelease: typeof Runtime.ghRelease;
  GH_VERSION: typeof Runtime.GH_VERSION;
}>(
  '../../../../libs/backend/cli-agent-runtime/src/lib/github-cli/gh-release-catalog',
);
const { buildGitClonePrefix, preparePrivateStage, publishStage } =
  jest.requireActual<{
    buildGitClonePrefix: typeof Runtime.buildGitClonePrefix;
    preparePrivateStage: typeof Runtime.preparePrivateStage;
    publishStage: typeof Runtime.publishStage;
  }>(
    '../../../../libs/backend/cli-agent-runtime/src/lib/github-cli/clone-workspace',
  );
const { readFolderIdentity } = jest.requireActual<{
  readFolderIdentity: typeof Runtime.readFolderIdentity;
}>(
  '../../../../libs/backend/cli-agent-runtime/src/lib/github-cli/clone-destination',
);
type GhProcessPort = Runtime.GhProcessPort;

const hash = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
async function* output(bytes: Buffer | string) {
  yield Buffer.from(bytes);
}
const nativeFixture = () =>
  process.platform === 'win32'
    ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'where.exe')
    : '/usr/bin/true';
const tar = () =>
  process.platform === 'win32'
    ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe')
    : '/usr/bin/tar';

describe('GitHub native filesystem and Git contracts', () => {
  let root: string;
  beforeEach(() => {
    root = fs.realpathSync.native(
      fs.mkdtempSync(join(tmpdir(), 'ptah-github-')),
    );
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('creates and extracts exactly one archive member with the system tool', () => {
    fs.mkdirSync(join(root, 'source'));
    fs.writeFileSync(
      join(root, 'source', 'member'),
      'synthetic archive payload',
    );
    const archive = join(root, 'fixture.tar');
    execFileSync(
      tar(),
      ['-cf', archive, '-C', join(root, 'source'), 'member'],
      { timeout: 10_000 },
    );
    expect(
      execFileSync(tar(), ['-xOf', archive, 'member'], {
        timeout: 10_000,
        encoding: 'utf8',
      }),
    ).toBe('synthetic archive payload');
  });

  it('creates, replaces and recovers managed files using real native identities and fake processes', async () => {
    const bytes = fs.readFileSync(nativeFixture());
    const archive = Buffer.from('synthetic archive');
    const release = catalog.ghRelease();
    if (!release) throw new Error('CI platform has no pinned release');
    jest.spyOn(catalog, 'ghRelease').mockReturnValue({
      ...release,
      bytes: archive.length,
      sha256: hash(archive),
    });
    const paths = {
      root: join(root, 'managed'),
      bin: join(root, 'managed', 'bin'),
      executable: join(
        root,
        'managed',
        'bin',
        process.platform === 'win32' ? 'gh.exe' : 'gh',
      ),
    };
    const starts: string[] = [];
    const processes: GhProcessPort = {
      start: ({ path, args }) => {
        starts.push(path);
        const probe = args[0] === '--version';
        if (probe) expect(launchGuardRefusal(executableGuard(path))).toBeNull();
        const stdout =
          args[0] === '-tvf'
            ? '-rwx------ fixture ' + release.member
            : probe
              ? 'gh version ' + catalog.GH_VERSION
              : path.endsWith('codesign')
                ? ''
                : bytes;
        return {
          stdout: output(stdout),
          stderr: output(''),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };
    const addPath = jest.fn();
    const resolver = { invalidate: jest.fn(), setManagedBlocked: jest.fn() };
    const installer = new GhInstaller({
      paths,
      processes,
      lock: new GhUseLock(),
      resolver,
      operationActive: () => false,
      addPath,
      request: {
        request: async () => ({ status: 200, body: output(archive) }),
      },
    });
    expect(await installer.install(new AbortController().signal)).toBe(
      'installed',
    );
    expect(fs.readFileSync(paths.executable)).toEqual(bytes);
    const oldIdentity = fs.lstatSync(paths.executable, { bigint: true });
    expect(await installer.install(new AbortController().signal)).toBe(
      'installed',
    );
    expect(fs.lstatSync(paths.executable, { bigint: true }).ino).not.toBe(
      oldIdentity.ino,
    );
    fs.writeFileSync(
      join(paths.root, 'gh.pending'),
      JSON.stringify({ next: hash(bytes), prior: null }),
      { mode: 0o700 },
    );
    expect(await installer.recoverAtBoot(new AbortController().signal)).toBe(
      'pinned',
    );
    expect(fs.existsSync(join(paths.root, 'gh.pending'))).toBe(false);
    expect(addPath).toHaveBeenLastCalledWith([paths.bin]);
    const fd = fs.openSync(paths.executable, 'r');
    try {
      const stats = [
        fs.lstatSync(paths.executable, { bigint: true }),
        fs.fstatSync(fd, { bigint: true }),
        fs.statSync(paths.executable, { bigint: true }),
      ];
      expect(stats.map(({ dev, ino }) => [dev, ino])).toEqual(
        [0, 1, 2].map(() => [stats[0].dev, stats[0].ino]),
      );
    } finally {
      fs.closeSync(fd);
    }
    expect(starts).toContain(paths.executable);
    addPath.mockClear();
    fs.writeFileSync(
      join(paths.root, 'gh.pending'),
      JSON.stringify({ next: '0'.repeat(64), prior: null }),
      { mode: 0o700 },
    );
    expect(await installer.recoverAtBoot(new AbortController().signal)).toBe(
      'policy-blocked',
    );
    expect(addPath).not.toHaveBeenCalled();
    expect(resolver.setManagedBlocked).toHaveBeenLastCalledWith(true);
  });

  it('launches a guarded native fixture and rejects an equal-length rewrite', () => {
    const fixture = join(
      root,
      process.platform === 'win32' ? 'guarded.exe' : 'guarded',
    );
    fs.copyFileSync(nativeFixture(), fixture);
    fs.chmodSync(fixture, 0o700);
    const guard = executableGuard(fixture);
    expect(launchGuardRefusal(guard)).toBeNull();
    execFileSync(fixture, process.platform === 'win32' ? ['where.exe'] : [], {
      timeout: 10_000,
      env: process.env,
    });
    const before = fs.statSync(fixture);
    const changed = fs.readFileSync(fixture);
    changed[changed.length - 1] ^= 1;
    fs.writeFileSync(fixture, changed);
    fs.utimesSync(fixture, before.atime, new Date(before.mtimeMs + 2000));
    expect(fs.statSync(fixture).size).toBe(before.size);
    expect(launchGuardRefusal(guard)).not.toBeNull();
  });

  it('replaces an executing file or preserves it on an OS sharing refusal', async () => {
    const live = join(
      root,
      process.platform === 'win32' ? 'running.exe' : 'running',
    );
    const replacement = join(
      root,
      process.platform === 'win32' ? 'next.exe' : 'next',
    );
    fs.copyFileSync(process.execPath, live);
    fs.chmodSync(live, 0o700);
    fs.copyFileSync(nativeFixture(), replacement);
    fs.chmodSync(replacement, 0o700);
    const child = spawn(
      live,
      ['-e', "process.stdout.write('ready'); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const closed = once(child, 'close');
    try {
      await once(child.stdout, 'data');
      try {
        fs.renameSync(replacement, live);
      } catch (error) {
        expect(process.platform).toBe('win32');
        expect(error).toMatchObject({
          code: expect.stringMatching(/EPERM|EACCES|EBUSY/),
        });
        expect(fs.statSync(live).size).toBe(fs.statSync(process.execPath).size);
      }
    } finally {
      child.kill();
      await closed;
    }
    if (fs.existsSync(replacement)) fs.renameSync(replacement, live);
    expect(fs.readFileSync(live)).toEqual(fs.readFileSync(nativeFixture()));
  }, 30_000);

  it('publishes a private stage by reservation and rename', async () => {
    const parent = await readFolderIdentity(root);
    const childPath = join(root, 'checkout');
    const prepared = await preparePrivateStage({ parent, childPath });
    if (!prepared.ok) throw new Error(prepared.code);
    if (process.platform !== 'win32')
      expect(fs.statSync(prepared.stage.staging.realPath).mode & 0o777).toBe(
        0o700,
      );
    fs.mkdirSync(join(prepared.stage.staging.realPath, '.git'));
    fs.writeFileSync(join(prepared.stage.staging.realPath, 'owned'), 'fixture');
    const published = await publishStage({
      parent,
      childPath,
      ...prepared.stage,
      platform: process.platform,
    });
    expect(published).toMatchObject({ ok: true });
    expect(fs.readFileSync(join(childPath, 'owned'), 'utf8')).toBe('fixture');
    expect(fs.existsSync(prepared.stage.staging.realPath)).toBe(false);
  });

  it('relocates a local checkout into its private stage before publication', async () => {
    const parent = await readFolderIdentity(root);
    const childPath = join(root, 'relocated');
    const prepared = await preparePrivateStage({ parent, childPath });
    if (!prepared.ok) throw new Error(prepared.code);
    const local = join(root, 'local-checkout');
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
    );
    execFileSync('git', ['init', '--quiet', '--template=', local], {
      env,
      timeout: 10_000,
    });
    fs.writeFileSync(join(local, 'owned'), 'relocated fixture');
    fs.renameSync(
      join(local, '.git'),
      join(prepared.stage.staging.realPath, '.git'),
    );
    fs.renameSync(
      join(local, 'owned'),
      join(prepared.stage.staging.realPath, 'owned'),
    );
    fs.rmdirSync(local);
    expect(
      (
        await publishStage({
          parent,
          childPath,
          ...prepared.stage,
          platform: process.platform,
        })
      ).ok,
    ).toBe(true);
    expect(fs.readFileSync(join(childPath, 'owned'), 'utf8')).toBe(
      'relocated fixture',
    );
    const relocatedRoot = execFileSync(
      'git',
      ['-C', childPath, 'rev-parse', '--show-toplevel'],
      { env, encoding: 'utf8', timeout: 10_000 },
    ).trim();
    expect(fs.realpathSync.native(relocatedRoot)).toBe(
      fs.realpathSync.native(childPath),
    );
  });

  it.each(['file', 'empty-directory', 'directory', 'symlink', 'dangling-link'])(
    'preserves a raced %s target',
    async (kind) => {
      const parent = await readFolderIdentity(root);
      const childPath = join(root, 'checkout');
      const prepared = await preparePrivateStage({ parent, childPath });
      if (!prepared.ok) throw new Error(prepared.code);
      const foreign = join(root, 'foreign');
      fs.mkdirSync(foreign);
      fs.writeFileSync(join(foreign, 'keep'), 'foreign');
      if (kind === 'file') fs.writeFileSync(childPath, 'foreign');
      else if (kind === 'empty-directory' || kind === 'directory') {
        fs.mkdirSync(childPath);
        if (kind === 'directory')
          fs.writeFileSync(join(childPath, 'keep'), 'foreign');
      } else
        fs.symlinkSync(
          kind === 'symlink' ? foreign : join(root, 'missing'),
          childPath,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      const identity = fs.lstatSync(childPath, { bigint: true });
      expect(
        (
          await publishStage({
            parent,
            childPath,
            ...prepared.stage,
            platform: process.platform,
          })
        ).ok,
      ).toBe(false);
      expect(fs.lstatSync(childPath, { bigint: true }).ino).toBe(identity.ino);
      expect(fs.readFileSync(join(foreign, 'keep'), 'utf8')).toBe('foreign');
      // A rename on Windows can replace a plain file, so only the check of publishStage protects it.
      if (process.platform === 'win32' && kind !== 'file') {
        expect(() =>
          fs.renameSync(prepared.stage.staging.realPath, childPath),
        ).toThrow();
        expect(fs.lstatSync(childPath, { bigint: true }).ino).toBe(
          identity.ino,
        );
      }
    },
  );

  it('uses the generated helper text with real Git and a fake gh under a spaced path', () => {
    const directory = join(root, 'helper with space');
    fs.mkdirSync(directory);
    const helper = join(directory, 'fixture-helper');
    fs.writeFileSync(
      helper,
      '#!/bin/sh\nprintf "username=synthetic-user\\npassword=synthetic-password\\n\\n"\n',
      { mode: 0o700 },
    );
    const env = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    };
    const result = execFileSync(
      'git',
      [
        ...buildGitClonePrefix(helper, 'https://github.com/fixture/repo.git'),
        'credential',
        'fill',
      ],
      {
        input: 'protocol=https\nhost=github.com\n\n',
        encoding: 'utf8',
        env,
        timeout: 10_000,
      },
    );
    expect(result).toContain('username=synthetic-user');
    expect(result).toContain('password=synthetic-password');
  });

  it('keeps OS managed paths absolute and ignores relative data roots', () => {
    expect(
      ghPaths('linux', { XDG_DATA_HOME: 'relative' }, '/fixture').root,
    ).toBe('/fixture/.local/share/ptah/tools/gh');
    expect(ghPaths('darwin', {}, '/fixture').bin).toBe(
      '/fixture/Library/Application Support/Ptah/tools/gh/bin',
    );
    expect(
      ghPaths('win32', { LOCALAPPDATA: 'C:\\fixture' }, 'C:\\fixture')
        .executable,
    ).toBe('C:\\fixture\\Ptah\\tools\\gh\\bin\\gh.exe');
  });
});
