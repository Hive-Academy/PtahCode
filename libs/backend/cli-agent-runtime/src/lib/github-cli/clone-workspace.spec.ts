import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { lstat, mkdir, rename, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type {
  IProcessSpawner,
  SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import { readFolderIdentity } from './clone-destination';
import {
  buildGitClonePrefix,
  cloneWorkspace,
  preparePrivateStage,
  publishStage,
  removePrivateStageSafely,
} from './clone-workspace';
import { GhUseLock } from './gh-executable-resolver';
import { executableGuard } from './gh-paths';
import { GhProcess } from './gh-process';
import type {
  GhProcessPort,
  GhResolverPort,
  OwnedProcess,
} from './github-ports';

function findGitExecutable(): string {
  const candidates = ['/usr/bin/git', '/usr/local/bin/git'];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
}

function createRealSpawner(): IProcessSpawner {
  return {
    spawnProcess(req) {
      const child = spawn(req.command, [...req.args], {
        cwd: req.cwd,
        env: req.env as NodeJS.ProcessEnv,
        detached: req.detached,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let resolveSpawn!: (pid: number | null) => void;
      const whenSpawned = new Promise<number | null>((resolve) => {
        resolveSpawn = resolve;
      });
      child.once('spawn', () => resolveSpawn(child.pid ?? null));
      child.once('error', () => resolveSpawn(null));
      return Object.assign(child, { whenSpawned }) as SpawnedProcessHandle;
    },
  };
}

function readyResolver(
  execPath: string,
  origin: 'user' | 'ptah' = 'user',
): GhResolverPort {
  let guard = executableGuard(execPath);
  return {
    resolve: async () => ({
      kind: 'ready',
      path: execPath,
      version: '2.63.0',
      origin,
      guard,
    }),
    invalidate: () => {
      guard = executableGuard(execPath);
    },
  };
}

describe('cloneWorkspace', () => {
  let root: string;
  let homeDir: string;
  let parentDir: string;
  let binDir: string;
  let fakeGhPath: string;
  let gitPath: string;

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ptah-clone-spec-')));
    homeDir = join(root, 'home');
    parentDir = join(root, 'parent');
    binDir = join(root, "bin with 'quote");
    mkdirSync(homeDir);
    mkdirSync(parentDir);
    mkdirSync(binDir);
    gitPath = findGitExecutable();
    fakeGhPath = join(binDir, 'gh');
    // Minimal native executable header for executableGuard in a space+quote path.
    writeFileSync(
      fakeGhPath,
      Buffer.from(
        process.platform === 'darwin'
          ? 'cffaedfe'
          : process.platform === 'win32'
            ? '4d5a0000'
            : '7f454c46',
        'hex',
      ),
    );
    chmodSync(fakeGhPath, 0o700);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function isolatedGitEnv(): NodeJS.ProcessEnv {
    return {
      PATH: dirname(gitPath),
      HOME: homeDir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    };
  }

  function createCommittedBareRepo(name = 'bare.git'): {
    barePath: string;
    headSha: string;
  } {
    const barePath = join(root, name);
    const seedPath = join(root, 'seed');
    mkdirSync(barePath);
    mkdirSync(seedPath);
    const env = isolatedGitEnv();
    execFileSync(gitPath, ['init', '--bare', barePath], { env });
    execFileSync(gitPath, ['init', seedPath], { env });
    execFileSync(
      gitPath,
      ['-C', seedPath, 'config', 'user.name', 'Ptah Test'],
      {
        env,
      },
    );
    execFileSync(
      gitPath,
      ['-C', seedPath, 'config', 'user.email', 'test@example.invalid'],
      { env },
    );
    writeFileSync(join(seedPath, 'README.md'), 'hello ptah\n');
    mkdirSync(join(seedPath, 'sub'));
    writeFileSync(join(seedPath, 'sub', 'data.txt'), 'payload-bytes\n');
    execFileSync(gitPath, ['-C', seedPath, 'add', '.'], { env });
    execFileSync(gitPath, ['-C', seedPath, 'commit', '-m', 'init'], { env });
    execFileSync(
      gitPath,
      ['-C', seedPath, 'push', barePath, 'HEAD:refs/heads/main'],
      {
        env,
      },
    );
    execFileSync(
      gitPath,
      ['-C', barePath, 'symbolic-ref', 'HEAD', 'refs/heads/main'],
      { env },
    );
    const headSha = execFileSync(
      gitPath,
      ['-C', barePath, 'rev-parse', 'HEAD'],
      {
        env,
        encoding: 'utf8',
      },
    ).trim();
    return { barePath, headSha };
  }

  function createRelocationProcessAdapter(
    addressMap: ReadonlyMap<string, string>,
  ): {
    processes: GhProcessPort;
    starts: Array<Parameters<GhProcessPort['start']>[0]>;
  } {
    const realProcesses = new GhProcess(createRealSpawner(), {
      lock: new GhUseLock(),
    });
    const starts: Array<Parameters<GhProcessPort['start']>[0]> = [];

    const runDirectGit = (
      input: Parameters<GhProcessPort['start']>[0],
      args: readonly string[],
      allowFileProtocol: boolean,
      rewriteStdoutFrom?: string,
      rewriteStdoutTo?: string,
    ): OwnedProcess => {
      const child = spawn(input.path, [...args], {
        cwd: input.cwd,
        env: {
          ...input.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_ALLOW_PROTOCOL: allowFileProtocol ? 'file' : 'https',
        } as NodeJS.ProcessEnv,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin?.end();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      let buf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        if (rewriteStdoutFrom && rewriteStdoutTo) {
          buf += chunk.toString('utf8');
        } else {
          stdout.write(chunk);
        }
      });
      child.stderr?.pipe(stderr);
      const end = new Promise<
        { kind: 'closed'; code: number | null } | { kind: 'not-started' }
      >((resolve) => {
        child.once('close', (code) => {
          if (rewriteStdoutFrom && rewriteStdoutTo) {
            stdout.end(
              Buffer.from(buf.split(rewriteStdoutFrom).join(rewriteStdoutTo)),
            );
          } else {
            stdout.end();
          }
          resolve({ kind: 'closed', code });
        });
      });
      return {
        stdout,
        stderr,
        end,
        stop: async () => {
          child.kill('SIGTERM');
          await end;
          return 'confirmed';
        },
      };
    };

    const processes: GhProcessPort = {
      start(input) {
        starts.push(input);
        const mapped = Array.from(addressMap.entries()).find(([httpsUrl]) =>
          input.args.includes(httpsUrl),
        );
        if (mapped && input.args.includes('clone')) {
          const [httpsUrl, fileUrl] = mapped;
          // Strip Prefix -c pairs and clone via local file transport in relocation fixture only.
          const cloneIdx = input.args.indexOf('clone');
          const mappedArgs = input.args
            .slice(cloneIdx)
            .map((a) => (a === httpsUrl ? fileUrl : a));
          return runDirectGit(
            input,
            [
              '-c',
              'credential.helper=',
              '-c',
              'http.followRedirects=false',
              ...mappedArgs,
            ],
            true,
          );
        }
        const firstMapped = addressMap.entries().next().value as
          [string, string] | undefined;
        if (
          firstMapped &&
          (input.args.includes('remote.origin.url') ||
            (input.args.includes('ls-remote') && input.args.includes('origin')))
        ) {
          return runDirectGit(
            input,
            input.args,
            false,
            firstMapped[1],
            firstMapped[0],
          );
        }
        return realProcesses.start(input);
      },
      terminateAll: () => realProcesses.terminateAll(),
      retryFenced: () => realProcesses.retryFenced(),
    };
    return { processes, starts };
  }

  it('rejects an equal-length earlier rewrite offline before clone without leaving staging or target', async () => {
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    writeFileSync(
      join(homeDir, '.gitconfig'),
      `[url "https://tie.invalid/"]\n\tinsteadOf = ${cloneUrl}\n`,
    );
    const lock = new GhUseLock();
    const realProcesses = new GhProcess(createRealSpawner(), { lock });
    const starts: Array<Parameters<GhProcessPort['start']>[0]> = [];
    const processes: GhProcessPort = {
      start(input) {
        starts.push(input);
        return realProcesses.start(input);
      },
      terminateAll: () => realProcesses.terminateAll(),
      retryFenced: () => realProcesses.retryFenced(),
    };

    const parent = await readFolderIdentity(parentDir);
    const childPath = join(parentDir, 'Repo');
    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath,
      processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      env: { PATH: dirname(gitPath), HOME: homeDir },
    });

    expect(result).toEqual({ kind: 'failed', code: 'clone-failed' });
    expect(starts).toHaveLength(1);
    expect(starts[0].args).toEqual([
      ...buildGitClonePrefix(fakeGhPath, cloneUrl),
      'ls-remote',
      '--get-url',
      '--',
      cloneUrl,
    ]);
    expect(starts[0].env).toMatchObject({
      GIT_ALLOW_PROTOCOL: 'https',
      GIT_CEILING_DIRECTORIES: parent.realPath,
    });
    expect(starts[0].args.join(' ')).not.toContain('--recursive');
    expect(existsSync(childPath)).toBe(false);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('clones real bare repository into private staging, relocates cleanly, and matches prefix, cwd, env, bytes, and fsck', async () => {
    const { barePath, headSha } = createCommittedBareRepo();
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const fileUrl = pathToFileURL(barePath).href;
    // Shorter global insteadOf + pushInsteadOf must not derail effective fetch URL.
    writeFileSync(
      join(homeDir, '.gitconfig'),
      `[url "ssh://git@github.com/"]\n\tpushInsteadOf = https://github.com/\n\tinsteadOf = https://github.com/\n`,
    );
    const adapter = createRelocationProcessAdapter(
      new Map([[cloneUrl, fileUrl]]),
    );
    const lock = new GhUseLock();
    const parent = await readFolderIdentity(parentDir);
    const childPath = join(parentDir, 'Repo');
    let observedStagingPath = '';

    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath,
      processes: adapter.processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      env: { PATH: dirname(gitPath), HOME: homeDir },
      onStagingCreated: (s) => {
        observedStagingPath = s.realPath;
      },
    });

    expect(result.kind).toBe('succeeded');
    if (result.kind !== 'succeeded') throw new Error('Expected succeeded');
    expect(result.empty).toBe(false);
    expect(result.checkout.realPath).toBe(childPath);
    expect(existsSync(observedStagingPath)).toBe(false);

    // Compare ls-remote and clone exact prefixes, cwd and env.
    const expectedPrefix = buildGitClonePrefix(fakeGhPath, cloneUrl);
    expect(adapter.starts[0].args).toEqual([
      ...expectedPrefix,
      'ls-remote',
      '--get-url',
      '--',
      cloneUrl,
    ]);
    expect(adapter.starts[1].args).toEqual([
      ...expectedPrefix,
      'clone',
      '--progress',
      '--origin',
      'origin',
      '--',
      cloneUrl,
      '.',
    ]);
    expect(adapter.starts[0].cwd).toBe(observedStagingPath);
    expect(adapter.starts[1].cwd).toBe(observedStagingPath);
    expect(adapter.starts[0].env).toEqual(adapter.starts[1].env);
    expect(adapter.starts[0].env['GIT_ALLOW_PROTOCOL']).toBe('https');
    expect(adapter.starts[0].env['GIT_CEILING_DIRECTORIES']).toBe(
      parent.realPath,
    );

    const env = isolatedGitEnv();
    expect(
      execFileSync(gitPath, ['-C', childPath, 'rev-parse', '--show-toplevel'], {
        env,
        encoding: 'utf8',
      }).trim(),
    ).toBe(childPath);
    expect(
      execFileSync(gitPath, ['-C', childPath, 'status', '--porcelain'], {
        env,
        encoding: 'utf8',
      }).trim(),
    ).toBe('');
    expect(
      execFileSync(gitPath, ['-C', childPath, 'rev-parse', 'HEAD'], {
        env,
        encoding: 'utf8',
      }).trim(),
    ).toBe(headSha);
    execFileSync(gitPath, ['-C', childPath, 'fsck', '--full'], { env });
    expect(readFileSync(join(childPath, 'README.md'), 'utf8')).toBe(
      'hello ptah\n',
    );
    expect(readFileSync(join(childPath, 'sub', 'data.txt'), 'utf8')).toBe(
      'payload-bytes\n',
    );
    execFileSync(gitPath, ['-C', childPath, 'fetch', 'origin'], { env });
  });

  it.each([
    ['empty directory', (p: string) => mkdirSync(p)],
    [
      'non-empty directory',
      (p: string) => {
        mkdirSync(p);
        writeFileSync(join(p, 'keep.txt'), 'keep');
      },
    ],
    ['regular file', (p: string) => writeFileSync(p, 'file-data')],
    [
      'directory symlink',
      (p: string, r: string) => {
        const t = join(r, 'sym-target');
        mkdirSync(t);
        symlinkSync(t, p);
      },
    ],
    [
      'dangling symlink',
      (p: string, r: string) => symlinkSync(join(r, 'missing'), p),
    ],
  ])(
    'refuses %s at publication and retains completed checkout in staging',
    async (_label, createTarget) => {
      const { barePath } = createCommittedBareRepo();
      const cloneUrl = 'https://github.com/Owner/Repo.git';
      const adapter = createRelocationProcessAdapter(
        new Map([[cloneUrl, pathToFileURL(barePath).href]]),
      );
      const lock = new GhUseLock();
      const parent = await readFolderIdentity(parentDir);
      const childPath = join(parentDir, 'Repo');
      let injected = false;
      let stagingPath = '';

      const result = await cloneWorkspace({
        owner: 'Owner',
        name: 'Repo',
        parent,
        childPath,
        processes: adapter.processes,
        lock,
        gitResolver: readyResolver(gitPath),
        ghResolver: readyResolver(fakeGhPath, 'ptah'),
        signal: new AbortController().signal,
        env: { PATH: dirname(gitPath), HOME: homeDir },
        onStagingCreated: (s) => {
          stagingPath = s.realPath;
        },
        fsHooks: {
          mkdir: async (p) => {
            if (!injected) {
              injected = true;
              createTarget(String(p), root);
            }
            return mkdir(p);
          },
        },
      });

      expect(result).toMatchObject({
        kind: 'failed',
        code: 'target-exists',
        retainedPath: stagingPath,
      });
      expect(existsSync(join(stagingPath, 'README.md'))).toBe(true);
      expect(lstatSync(childPath)).toBeDefined();
    },
  );

  it('keeps foreign file in reserved final folder while retaining stage', async () => {
    const { barePath } = createCommittedBareRepo();
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const adapter = createRelocationProcessAdapter(
      new Map([[cloneUrl, pathToFileURL(barePath).href]]),
    );
    const lock = new GhUseLock();
    const parent = await readFolderIdentity(parentDir);
    const childPath = join(parentDir, 'Repo');
    let stagingPath = '';

    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath,
      processes: adapter.processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      env: { PATH: dirname(gitPath), HOME: homeDir },
      onStagingCreated: (s) => {
        stagingPath = s.realPath;
      },
      fsHooks: {
        rename: async (src, dst) => {
          writeFileSync(join(String(dst), 'foreign.txt'), 'foreign');
          return rename(src, dst);
        },
      },
    });

    expect(result).toMatchObject({
      kind: 'failed',
      code: 'target-exists',
      childPath,
      retainedPath: stagingPath,
    });
    expect(readFileSync(join(childPath, 'foreign.txt'), 'utf8')).toBe(
      'foreign',
    );
    expect(readFileSync(join(stagingPath, 'README.md'), 'utf8')).toBe(
      'hello ptah\n',
    );
  });

  it('rejects a changed .git file in staging and retains staging', async () => {
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const lock = new GhUseLock();
    let call = 0;
    let stageDir = '';
    const processes: GhProcessPort = {
      start(input) {
        call++;
        async function* out() {
          if (call === 1) yield Buffer.from(cloneUrl + '\n');
        }
        async function* empty() {
          // empty stream
        }
        if (call === 2) {
          // Simulate a tampered .git pointer file instead of a real directory.
          writeFileSync(join(input.cwd, '.git'), 'gitdir: /outside\n');
        }
        return {
          stdout: out(),
          stderr: empty(),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };

    const parent = await readFolderIdentity(parentDir);
    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath: join(parentDir, 'Repo'),
      processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      onStagingCreated: (s) => {
        stageDir = s.realPath;
      },
    });

    expect(result).toMatchObject({
      kind: 'failed',
      code: 'clone-failed',
      retainedPath: stageDir,
    });
    expect(existsSync(join(stageDir, '.git'))).toBe(true);
  });

  it('removes incomplete stage only after confirmed stop without following symlinks inside stage', async () => {
    const outsideDir = join(root, 'outside');
    mkdirSync(outsideDir);
    const outsideSecret = join(outsideDir, 'keep.txt');
    writeFileSync(outsideSecret, 'untouched');

    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const lock = new GhUseLock();
    const controller = new AbortController();
    let call = 0;
    let stopResolved!: (v: 'confirmed' | 'unconfirmed') => void;
    let endResolved!: (v: { kind: 'closed'; code: number | null }) => void;
    let stageDir = '';
    const stdoutPipe = new PassThrough();
    const stderrPipe = new PassThrough();

    const processes: GhProcessPort = {
      start(input) {
        call++;
        if (call === 1) {
          async function* out() {
            yield Buffer.from(cloneUrl + '\n');
          }
          async function* empty() {
            // empty
          }
          return {
            stdout: out(),
            stderr: empty(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        // Place a symlink to outsideDir inside the incomplete staging directory.
        symlinkSync(outsideDir, join(input.cwd, 'escape-link'));
        const end = new Promise<{ kind: 'closed'; code: number | null }>(
          (resolve) => {
            endResolved = resolve;
          },
        );
        return {
          stdout: stdoutPipe,
          stderr: stderrPipe,
          end,
          stop: () =>
            new Promise<'confirmed' | 'unconfirmed'>((resolve) => {
              stopResolved = resolve;
            }),
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };

    const parent = await readFolderIdentity(parentDir);
    const runPromise = cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath: join(parentDir, 'Repo'),
      processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: controller.signal,
      onStagingCreated: (s) => {
        stageDir = s.realPath;
      },
    });

    while (call < 2) {
      await new Promise((r) => setTimeout(r, 5));
    }
    controller.abort();
    await new Promise((r) => setTimeout(r, 10));

    // Unconfirmed stop retains staging and lease.
    stopResolved('unconfirmed');
    const firstResult = await runPromise;
    expect(firstResult.kind).toBe('stop-failed');
    if (firstResult.kind !== 'stop-failed')
      throw new Error('Expected stop-failed');
    expect(firstResult.retainedPath).toBe(stageDir);
    expect(existsSync(stageDir)).toBe(true);

    // Retry stop confirms and removes stage without following escape-link.
    const retryPromise = firstResult.retryStop();
    endResolved({ kind: 'closed', code: null });
    stdoutPipe.end();
    stderrPipe.end();
    stopResolved('confirmed');
    await expect(retryPromise).resolves.toEqual({ stop: 'confirmed' });
    expect(existsSync(stageDir)).toBe(false);
    expect(readFileSync(outsideSecret, 'utf8')).toBe('untouched');
  });

  it('refuses stage removal when parent or stage identity was substituted', async () => {
    const parent = await readFolderIdentity(parentDir);
    const stagePath = mkdtempSync(join(parentDir, '.ptah-clone-'));
    chmodSync(stagePath, 0o700);
    const stage = await readFolderIdentity(stagePath);

    // Substitute stage with a directory having a new inode.
    // The old directory stays, so its inode number cannot come back.
    renameSync(stagePath, join(parentDir, 'old-stage'));
    mkdirSync(stagePath, { mode: 0o700 });
    writeFileSync(join(stagePath, 'foreign.txt'), 'keep');

    await expect(removePrivateStageSafely(parent, stage)).resolves.toBe(false);
    expect(readFileSync(join(stagePath, 'foreign.txt'), 'utf8')).toBe('keep');
  });

  it('retries Windows rename on EBUSY and checks target absent before each attempt', async () => {
    const parent = await readFolderIdentity(parentDir);
    const stagePath = mkdtempSync(join(parentDir, '.ptah-clone-'));
    chmodSync(stagePath, 0o700);
    mkdirSync(join(stagePath, '.git'));
    const staging = await readFolderIdentity(stagePath);
    const childPath = join(parentDir, 'Repo');

    const norm = (p: string) => p.replace(/\\/g, '/');
    let renameTries = 0;
    const result = await publishStage({
      parent,
      staging,
      childPath,
      platform: 'win32',
      fsHooks: {
        lstat: (p, opts) => lstat(norm(p), opts),
        realpath: (p) => realpathSync.native(norm(p)),
        rename: async (src, dst) => {
          renameTries++;
          if (renameTries < 3) {
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          }
          return rename(src, dst);
        },
      },
    });

    expect(renameTries).toBe(3);
    expect(result).toEqual({
      ok: true,
      checkout: {
        realPath: childPath,
        dev: staging.dev,
        ino: staging.ino,
      },
    });
    expect(existsSync(stagePath)).toBe(false);

    // Existing target on Windows fails immediately without rename.
    const stage2Path = mkdtempSync(join(parentDir, '.ptah-clone-'));
    chmodSync(stage2Path, 0o700);
    mkdirSync(join(stage2Path, '.git'));
    const staging2 = await readFolderIdentity(stage2Path);
    const renameSpy = jest.fn(rename);
    const blocked = await publishStage({
      parent,
      staging: staging2,
      childPath,
      platform: 'win32',
      fsHooks: {
        lstat: (p, opts) => lstat(norm(p), opts),
        realpath: (p) => realpathSync.native(norm(p)),
        rename: renameSpy,
      },
    });
    expect(blocked).toEqual({ ok: false, code: 'target-exists' });
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it('keeps retainedPath on confirmed retryStop after clone completes (S2)', async () => {
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const lock = new GhUseLock();
    const controller = new AbortController();
    let call = 0;
    let stageDir = '';
    let stopResolved!: (v: 'confirmed' | 'unconfirmed') => void;
    let endResolved!: (v: { kind: 'closed'; code: number | null }) => void;
    const stdoutPipe = new PassThrough();
    const stderrPipe = new PassThrough();

    const processes: GhProcessPort = {
      start(input) {
        call++;
        if (call === 1) {
          return {
            stdout: (async function* () {
              yield Buffer.from(cloneUrl + '\n');
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (call === 2) {
          mkdirSync(join(input.cwd, '.git'));
          writeFileSync(join(input.cwd, 'README.md'), 'cloned\n');
          return {
            stdout: (async function* () {
              // empty
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: stdoutPipe,
          stderr: stderrPipe,
          end: new Promise<{ kind: 'closed'; code: number | null }>((r) => {
            endResolved = r;
          }),
          stop: () =>
            new Promise<'confirmed' | 'unconfirmed'>((r) => {
              stopResolved = r;
            }),
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };

    const parent = await readFolderIdentity(parentDir);
    const runPromise = cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath: join(parentDir, 'Repo'),
      processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: controller.signal,
      onStagingCreated: (s) => {
        stageDir = s.realPath;
      },
    });

    while (call < 3) await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    await new Promise((r) => setTimeout(r, 10));
    stopResolved('unconfirmed');
    const first = await runPromise;
    expect(first.kind).toBe('stop-failed');
    if (first.kind !== 'stop-failed') throw new Error('Expected stop-failed');

    const retry = first.retryStop();
    endResolved({ kind: 'closed', code: null });
    stdoutPipe.end();
    stderrPipe.end();
    stopResolved('confirmed');
    await expect(retry).resolves.toEqual({
      stop: 'confirmed',
      retainedPath: stageDir,
    });
    expect(existsSync(join(stageDir, 'README.md'))).toBe(true);
  });

  it('accepts volume ignoring chmod when owner/identity/parent match, and removes empty stage on chmod error (S4, X2, minor 4)', async () => {
    const { barePath } = createCommittedBareRepo();
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const adapter = createRelocationProcessAdapter(
      new Map([[cloneUrl, pathToFileURL(barePath).href]]),
    );
    const parent = await readFolderIdentity(parentDir);
    const childPath = join(parentDir, 'Repo');

    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath,
      processes: adapter.processes,
      lock: new GhUseLock(),
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      env: { PATH: dirname(gitPath), HOME: homeDir },
      fsHooks: {
        chmod: async () => undefined,
        lstat: async (p, opts) => {
          const stat = await lstat(p, opts);
          if (String(p).includes('.ptah-clone-')) {
            return Object.assign(
              Object.create(Object.getPrototypeOf(stat)),
              stat,
              {
                mode: (stat.mode & ~BigInt(0o777)) | BigInt(0o777),
              },
            );
          }
          return stat;
        },
      },
    });
    expect(result.kind).toBe('succeeded');
    expect(existsSync(join(childPath, 'README.md'))).toBe(true);

    // Chmod error removes empty stage via non-recursive rmdir and omits retainedPath; failed rmdir retains path.
    const rmdirSpy = jest.fn(rmdir);
    const failChmod = await preparePrivateStage({
      parent,
      childPath: join(parentDir, 'Repo2'),
      fsHooks: {
        chmod: async () => {
          throw Object.assign(new Error('perm'), { code: 'EPERM' });
        },
        rmdir: rmdirSpy,
      },
    });
    expect(failChmod).toEqual({ ok: false, code: 'destination-not-writable' });
    expect(rmdirSpy).toHaveBeenCalledTimes(1);
    expect(
      readdirSync(parentDir).filter((entry) =>
        entry.startsWith('.ptah-clone-'),
      ),
    ).toEqual([]);

    const failBoth = await preparePrivateStage({
      parent,
      childPath: join(parentDir, 'Repo3'),
      fsHooks: {
        chmod: async () => {
          throw Object.assign(new Error('perm'), { code: 'EPERM' });
        },
        rmdir: async () => {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        },
      },
    });
    expect(failBoth.ok).toBe(false);
    if (failBoth.ok) throw new Error('Expected failure');
    expect(failBoth.retainedPath).toBeDefined();
    expect(existsSync(failBoth.retainedPath as string)).toBe(true);
  });

  it('sets retainedPath to childPath when post-rename verification fails (M8)', async () => {
    const { barePath } = createCommittedBareRepo();
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const adapter = createRelocationProcessAdapter(
      new Map([[cloneUrl, pathToFileURL(barePath).href]]),
    );
    const parent = await readFolderIdentity(parentDir);
    const childPath = join(parentDir, 'Repo');
    let renamed = false;

    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath,
      processes: adapter.processes,
      lock: new GhUseLock(),
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      env: { PATH: dirname(gitPath), HOME: homeDir },
      fsHooks: {
        rename: async (src, dst) => {
          renamed = true;
          return rename(src, dst);
        },
        lstat: async (p, opts) => {
          const stat = await lstat(p, opts);
          if (renamed && String(p) === childPath) {
            return Object.assign(
              Object.create(Object.getPrototypeOf(stat)),
              stat,
              {
                ino: stat.ino + BigInt(999),
              },
            );
          }
          return stat;
        },
      },
    });
    expect(result).toEqual({
      kind: 'failed',
      code: 'identity-changed',
      retainedPath: childPath,
      childPath,
    });
  });

  it('retains path when failed incomplete clone cannot remove stage (HK1), keeps stderr tail (HK2), and releases lease on stream error (minor 3)', async () => {
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const lock = new GhUseLock();
    const parent = await readFolderIdentity(parentDir);

    // HK2: 80 KiB progress before disk-full message.
    let call = 0;
    const hk2Processes: GhProcessPort = {
      start() {
        call++;
        if (call === 1) {
          return {
            stdout: (async function* () {
              yield Buffer.from(cloneUrl + '\n');
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: (async function* () {
            // empty
          })(),
          stderr: (async function* () {
            yield Buffer.alloc(80 * 1024, 'x');
            yield Buffer.from(
              '\nfatal: write error: No space left on device\n',
            );
          })(),
          end: Promise.resolve({ kind: 'closed', code: 128 }),
          stop: async () => 'confirmed',
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };
    const hk2Result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath: join(parentDir, 'RepoHk2'),
      processes: hk2Processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
    });
    expect(hk2Result).toEqual({ kind: 'failed', code: 'disk-full' });

    // HK1: failed clone whose stage cannot be removed reports retainedPath.
    let hk1Stage = '';
    call = 0;
    const hk1Processes: GhProcessPort = {
      start(input) {
        call++;
        if (call === 1) {
          return {
            stdout: (async function* () {
              yield Buffer.from(cloneUrl + '\n');
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        // Substitute stage mode so removePrivateStageSafely refuses removal.
        chmodSync(input.cwd, 0o755);
        return {
          stdout: (async function* () {
            // empty
          })(),
          stderr: (async function* () {
            yield Buffer.from('fatal: clone failed');
          })(),
          end: Promise.resolve({ kind: 'closed', code: 1 }),
          stop: async () => 'confirmed',
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };
    const hk1Result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath: join(parentDir, 'RepoHk1'),
      processes: hk1Processes,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      onStagingCreated: (s) => {
        hk1Stage = s.realPath;
      },
    });
    expect(hk1Result).toMatchObject({
      kind: 'failed',
      code: 'clone-failed',
      retainedPath: hk1Stage,
    });
    expect(existsSync(hk1Stage)).toBe(true);

    // Minor 3: stream read error releases lease and cleans up stage.
    call = 0;
    const errProcesses: GhProcessPort = {
      start() {
        call++;
        if (call === 1) {
          return {
            stdout: (async function* () {
              yield Buffer.from(cloneUrl + '\n');
            })(),
            stderr: (async function* () {
              // empty
            })(),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: {
            async *[Symbol.asyncIterator]() {
              yield Buffer.alloc(0);
              throw new Error('stream read failure');
            },
          },
          stderr: (async function* () {
            // empty
          })(),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        };
      },
      terminateAll: async () => 'confirmed',
      retryFenced: async () => 'confirmed',
    };
    let errStage = '';
    const errResult = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath: join(parentDir, 'RepoErr'),
      processes: errProcesses,
      lock,
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      onStagingCreated: (s) => {
        errStage = s.realPath;
      },
    });
    expect(errResult).toEqual({ kind: 'failed', code: 'clone-failed' });
    expect(existsSync(errStage)).toBe(false);
    const excl = await lock.acquireExclusive(new AbortController().signal);
    excl.release();
  });

  it('attaches staging identity to retainedPath when proved and omits it when unproved (N10, Y5)', async () => {
    const { barePath } = createCommittedBareRepo();
    const cloneUrl = 'https://github.com/Owner/Repo.git';
    const adapter = createRelocationProcessAdapter(
      new Map([[cloneUrl, pathToFileURL(barePath).href]]),
    );
    const parent = await readFolderIdentity(parentDir);
    const childPath = join(parentDir, 'RepoVerifiedFailGit');
    let renamed = false;

    const result = await cloneWorkspace({
      owner: 'Owner',
      name: 'Repo',
      parent,
      childPath,
      processes: adapter.processes,
      lock: new GhUseLock(),
      gitResolver: readyResolver(gitPath),
      ghResolver: readyResolver(fakeGhPath, 'ptah'),
      signal: new AbortController().signal,
      env: { PATH: dirname(gitPath), HOME: homeDir },
      fsHooks: {
        rename: async (src, dst) => {
          renamed = true;
          return rename(src, dst);
        },
        lstat: async (p, opts) => {
          if (renamed && String(p) === join(childPath, '.git')) {
            throw Object.assign(new Error('missing git'), { code: 'ENOENT' });
          }
          return lstat(p, opts);
        },
      },
    });
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('Expected failed');
    expect(result.code).toBe('identity-changed');
    expect(result.retainedPath).toBe(childPath);
    const realChildStat = await lstat(childPath, { bigint: true });
    expect(result.staging).toEqual({
      realPath: childPath,
      dev: realChildStat.dev,
      ino: realChildStat.ino,
    });

    // preparePrivateStage retains staging identity only when lstat proved the stage.
    const uidSpy = jest.spyOn(process, 'getuid').mockReturnValue(999_999);
    try {
      const uidFail = await preparePrivateStage({
        parent,
        childPath: join(parentDir, 'RepoUidFail'),
        fsHooks: {
          rmdir: async () => {
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          },
        },
      });
      expect(uidFail.ok).toBe(false);
      if (uidFail.ok) throw new Error('Expected failure');
      expect(uidFail.retainedPath).toBeDefined();
      expect(uidFail.staging?.realPath).toBe(uidFail.retainedPath);
    } finally {
      uidSpy.mockRestore();
    }

    let stageLstatCalls = 0;
    const lstatFail = await preparePrivateStage({
      parent,
      childPath: join(parentDir, 'RepoLstatFail'),
      fsHooks: {
        lstat: async (p, opts) => {
          if (String(p).includes('.ptah-clone-')) {
            stageLstatCalls++;
            if (stageLstatCalls === 1) {
              throw Object.assign(new Error('io'), { code: 'EIO' });
            }
          }
          return lstat(p, opts);
        },
        rmdir: async () => {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        },
      },
    });
    expect(lstatFail.ok).toBe(false);
    if (lstatFail.ok) throw new Error('Expected failure');
    expect(lstatFail.retainedPath).toBeDefined();
    expect(lstatFail.staging).toBeUndefined();
  });
});
