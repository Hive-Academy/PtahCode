import { execFile } from 'node:child_process';
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CommandOptions, GithubCommands } from './github-readiness';
import {
  GitAccess,
  type GitAccessContext,
  type GitAccessState,
} from './git-access';

const exec = promisify(execFile);
const REMOTE = 'https://github.com/ptah-test/access.git';
const GH_PATH = '/test-only/gh';

describe('GitAccess with isolated real Git', () => {
  let root: string;
  let home: string;
  let xdg: string;
  let globalConfig: string;
  let bare: string;
  let checkout: string;
  let identity: GitAccessContext['storedIdentity'];
  let commands: Pick<GithubCommands, 'run'>;
  let gitCalls: string[][];
  let ghCalls: string[][];
  let networkCalls: string[][];
  let failAuth: boolean;
  let failGh: boolean;
  let ghMutation: (() => Promise<void>) | undefined;
  let windowId: number;
  let currentLogin: string;
  let generation: number;
  let operationOpen: boolean;
  let activePath: string | null;
  let previous: GitAccessState;

  const env = () => ({
    PATH: process.env.PATH ?? '',
    HOME: home,
    XDG_CONFIG_HOME: xdg,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_TERMINAL_PROMPT: '0',
  });

  const rawGit = async (
    args: readonly string[],
  ): Promise<{ stdout: string; stderr: string; code: number }> => {
    try {
      const result = await exec('git', [...args], {
        cwd: root,
        env: env(),
        timeout: 10_000,
      });
      return { stdout: result.stdout, stderr: result.stderr, code: 0 };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; code?: number };
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? '',
        code: typeof e.code === 'number' ? e.code : 1,
      };
    }
  };

  const config = async (file: string, key: string, value: string) => {
    await rawGit(['config', '--file', file, '--add', key, value]);
  };

  const setRemote = async (fetchUrl: string, pushUrl = fetchUrl) => {
    await rawGit(['-C', checkout, 'remote', 'set-url', 'origin', fetchUrl]);
    await rawGit([
      '-C',
      checkout,
      'config',
      '--unset-all',
      'remote.origin.pushurl',
    ]);
    if (pushUrl !== fetchUrl)
      await rawGit([
        '-C',
        checkout,
        'config',
        '--add',
        'remote.origin.pushurl',
        pushUrl,
      ]);
  };

  const refs = async () => {
    const result = await rawGit([
      '--git-dir',
      bare,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
    ]);
    return result.stdout.trim().split('\n').filter(Boolean).sort();
  };

  const seedRef = async () => {
    const tree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    const result = await rawGit([
      '-C',
      checkout,
      'commit-tree',
      tree,
      '-m',
      'isolated test seed',
    ]);
    if (result.code !== 0) throw new Error('Unable to seed local test ref');
    const oid = result.stdout.trim();
    await rawGit(['-C', checkout, 'update-ref', 'refs/heads/main', oid]);
    await rawGit(['-C', checkout, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
    await cp(join(checkout, '.git', 'objects'), join(bare, 'objects'), {
      recursive: true,
    });
    expect(
      (await rawGit(['--git-dir', bare, 'update-ref', 'refs/heads/main', oid]))
        .code,
    ).toBe(0);
    return oid;
  };

  const realRunner = async <T>(
    tool: 'gh' | 'git',
    args: readonly string[],
    options: CommandOptions,
    parse: (out: string, err: string, code: number | null) => T,
  ) => {
    if (options.beforeStart && !options.beforeStart())
      return { kind: 'stale' as const };
    if (tool === 'gh') {
      ghCalls.push([...args]);
      if (ghMutation) await ghMutation();
      return {
        kind: 'ok' as const,
        value: parse('', failGh ? 'synthetic gh failure' : '', failGh ? 1 : 0),
      };
    }
    gitCalls.push([...args]);
    let actual = [...args];
    if (args.includes('ls-remote') || args.includes('push')) {
      networkCalls.push([...args]);
      if (failAuth && args.includes('ls-remote'))
        return {
          kind: 'ok' as const,
          value: parse('', 'fatal: Authentication failed for github.com', 128),
        };
      // Test-only command-boundary transport mapping. Stored remote addresses remain HTTPS.
      actual = actual.map((arg) => (arg === 'origin' ? bare : arg));
    }
    if (options.signal.aborted || options.beforeDispatch?.aborted)
      return { kind: 'cancelled' as const };
    const result = await rawGit(actual);
    return {
      kind: 'ok' as const,
      value: parse(result.stdout, result.stderr, result.code),
    };
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ptah-git-access-'));
    home = join(root, 'home');
    xdg = join(root, 'xdg-config');
    globalConfig = join(root, 'global.gitconfig');
    bare = join(root, 'origin.git');
    checkout = join(root, 'checkout');
    await Promise.all([mkdir(home), mkdir(xdg), writeFile(globalConfig, '')]);
    await rawGit(['init', '--bare', bare]);
    await rawGit(['init', checkout]);
    await rawGit(['-C', checkout, 'config', 'user.name', 'Synthetic Test']);
    await rawGit([
      '-C',
      checkout,
      'config',
      'user.email',
      'synthetic@example.invalid',
    ]);
    await rawGit(['-C', checkout, 'remote', 'add', 'origin', REMOTE]);
    await seedRef();
    const realPath = await realpath(checkout);
    const info = await stat(realPath, { bigint: true });
    identity = { realPath, dev: info.dev, ino: info.ino };
    gitCalls = [];
    ghCalls = [];
    networkCalls = [];
    failAuth = false;
    failGh = false;
    setupReport.mockClear();
    ghMutation = undefined;
    windowId = 41;
    currentLogin = 'tester';
    generation = 4;
    operationOpen = true;
    activePath = checkout;
    previous = 'needs-setup';
    commands = { run: realRunner };
  });

  afterEach(async () => rm(root, { recursive: true, force: true }));

  const context = (
    overrides: Partial<GitAccessContext> = {},
  ): GitAccessContext => ({
    checkout,
    expectedRemote: REMOTE,
    storedIdentity: identity,
    activePath: () => activePath,
    identity: async () => currentLogin,
    ownerWindowId: 41,
    currentWindowId: () => windowId,
    login: 'tester',
    accountGeneration: 4,
    currentAccount: () => ({ login: currentLogin, generation }),
    operationOpen: () => operationOpen,
    permissions: { push: true },
    previousAccess: () => previous,
    ghPath: GH_PATH,
    ...overrides,
  });

  const setupReport = jest.fn();
  const sut = () => new GitAccess(commands, setupReport);
  const check = (ctx = context()) =>
    sut().check(ctx, new AbortController().signal);

  it('uses effective fetch and push addresses and refuses rewritten fetch before contact', async () => {
    await config(
      globalConfig,
      'url.https://github.com/other/.insteadOf',
      'https://github.com/ptah-test/',
    );
    expect(
      (
        await rawGit(['-C', checkout, 'remote', 'get-url', '--all', 'origin'])
      ).stdout.trim(),
    ).toBe('https://github.com/other/access.git');
    expect(await check()).toBe('inconclusive');
    expect(networkCalls).toHaveLength(0);
  });

  it('refuses a second effective push address before contact', async () => {
    await setRemote(REMOTE);
    await config(
      join(checkout, '.git', 'config'),
      'remote.origin.pushurl',
      REMOTE,
    );
    await config(
      join(checkout, '.git', 'config'),
      'remote.origin.pushurl',
      'https://github.com/ptah-test/other.git',
    );
    expect(
      (
        await rawGit([
          '-C',
          checkout,
          'remote',
          'get-url',
          '--push',
          '--all',
          'origin',
        ])
      ).stdout
        .trim()
        .split('\n'),
    ).toHaveLength(2);
    expect(await check()).toBe('inconclusive');
    expect(networkCalls).toHaveLength(0);
  });

  it('maps ls-remote and dry-run push to a local bare origin and leaves every ref unchanged', async () => {
    const before = await refs();
    expect(before).toHaveLength(1);
    expect(await check()).toBe('verified');
    expect(networkCalls.map((args) => args.includes('--dry-run'))).toEqual([
      false,
      true,
    ]);
    expect(await refs()).toEqual(before);
  });

  it('treats an empty remote as a valid state and never attempts a push', async () => {
    await rawGit(['--git-dir', bare, 'update-ref', '-d', 'refs/heads/main']);
    expect(await check()).toBe('empty');
    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0]).toContain('ls-remote');
  });

  it('reports read-only after reading refs and never attempts a dry-run push', async () => {
    expect(await check(context({ permissions: { push: false } }))).toBe(
      'read-only',
    );
    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0]).toContain('ls-remote');
  });

  it.each([
    [
      'global generic helper',
      'global',
      'credential.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'local generic helper',
      'local',
      'credential.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'worktree generic helper',
      'worktree',
      'credential.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'global gist helper',
      'global',
      'credential.https://gist.github.com.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'global GitHub URL helper',
      'global',
      'credential.https://github.com.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'GitHub custom port helper',
      'global',
      'credential.https://github.com:8443.helper',
      'cache',
      'needs-setup',
    ],
    [
      'GitHub path helper',
      'global',
      'credential.https://github.com/ptah-test.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'GitHub user helper',
      'global',
      'credential.https://tester@github.com.helper',
      'cache',
      'foreign-helper',
    ],
    [
      'unrelated host scoped helper',
      'global',
      'credential.https://example.invalid.helper',
      'cache',
      'needs-setup',
    ],
  ])(
    'classifies %s after authentication failure',
    async (_name, scope, key, helper, expected) => {
      failAuth = true;
      const file =
        scope === 'local'
          ? join(checkout, '.git', 'config')
          : scope === 'worktree'
            ? join(checkout, '.git', 'config.worktree')
            : globalConfig;
      if (scope === 'worktree')
        await rawGit([
          '-C',
          checkout,
          'config',
          'extensions.worktreeConfig',
          'true',
        ]);
      await config(file, key, helper);
      const before = await readFile(file);
      expect(await check()).toBe(expected);
      expect(await readFile(file)).toEqual(before);
    },
  );

  it.each(['github.com', 'gist.github.com'])(
    'recognizes an explicit empty reset for %s as safe',
    async (host) => {
      failAuth = true;
      await config(globalConfig, `credential.https://${host}.helper`, '');
      expect(await check()).toBe('needs-setup');
    },
  );

  it('detects a mixed generic and gh helper chain as foreign', async () => {
    failAuth = true;
    await config(
      globalConfig,
      'credential.helper',
      GH_PATH + ' auth git-credential',
    );
    await config(
      join(checkout, '.git', 'config'),
      'credential.helper',
      'cache',
    );
    expect(await check()).toBe('foreign-helper');
  });

  it('honors an empty helper reset before a later recognized gh helper', async () => {
    failAuth = true;
    for (const host of ['github.com', 'gist.github.com']) {
      const key = 'credential.https://' + host + '.helper';
      await config(globalConfig, key, 'cache');
      await config(globalConfig, key, '');
      await config(globalConfig, key, '!' + GH_PATH + ' auth git-credential');
    }
    expect(await check()).toBe('needs-setup');
  });

  it('loads included configuration in order and detects included foreign helpers', async () => {
    failAuth = true;
    const included = join(root, 'included.gitconfig');
    await config(included, 'credential.helper', 'cache');
    await config(globalConfig, 'include.path', included);
    expect(await check()).toBe('foreign-helper');
  });

  it('returns declined on repeated Check when access still needs setup', async () => {
    failAuth = true;
    previous = 'declined';
    const before = await readFile(globalConfig);
    expect(await check()).toBe('declined');
    expect(await readFile(globalConfig)).toEqual(before);
    expect(await check()).toBe('declined');
    expect(networkCalls.every((args) => !args.includes('--dry-run'))).toBe(
      true,
    );
  });

  it('decline leaves configuration bytes identical', async () => {
    const initial = Buffer.from('[credential]\n\thelper = cache\n');
    await writeFile(globalConfig, initial);
    const before = await readFile(globalConfig);
    expect(
      await sut().answer(context(), 'decline', new AbortController().signal),
    ).toBe('declined');
    expect(await readFile(globalConfig)).toEqual(before);
  });

  it.each([
    ['wrong window', { currentWindowId: () => 99 }],
    [
      'changed account',
      { currentAccount: () => ({ login: 'someone-else', generation: 4 }) },
    ],
    ['closed operation', { operationOpen: () => false }],
    ['inactive checkout', { activePath: () => null }],
  ])('does not run setup-git for %s', async (_label, override) => {
    failAuth = true;
    let identityReads = 0;
    const ctx = context({
      ...override,
      identity: async () => {
        identityReads += 1;
        return 'tester';
      },
    });
    const before = await readFile(globalConfig).catch(() => Buffer.alloc(0));
    await sut().answer(ctx, 'allow', new AbortController().signal);
    expect(ghCalls.some((args) => args.includes('setup-git'))).toBe(false);
    expect(await readFile(globalConfig).catch(() => Buffer.alloc(0))).toEqual(
      before,
    );
    expect(identityReads).toBeLessThanOrEqual(1);
  });

  it('checks access again after successful consent and setup', async () => {
    failAuth = true;
    ghMutation = async () => {
      await config(
        globalConfig,
        'credential.https://github.com.helper',
        '!gh auth git-credential',
      );
      failAuth = false;
    };
    expect(
      await sut().answer(context(), 'allow', new AbortController().signal),
    ).toBe('verified');
    expect(ghCalls).toEqual([
      ['auth', 'setup-git', '--hostname', 'github.com'],
    ]);
  });

  it('reports unchanged settings only when failed synthetic gh leaves config bytes unchanged', async () => {
    failAuth = true;
    failGh = true;
    const before = await readFile(globalConfig).catch(() => Buffer.alloc(0));
    const result = await sut().answer(
      context(),
      'allow',
      new AbortController().signal,
    );
    expect(ghCalls).toEqual([
      ['auth', 'setup-git', '--hostname', 'github.com'],
    ]);
    expect(result).toBe('setup-failed');
    expect(setupReport.mock.calls).toEqual([
      [{ result: 'refused', settings: 'unchanged' }],
    ]);
    expect(await readFile(globalConfig).catch(() => Buffer.alloc(0))).toEqual(
      before,
    );
  });

  it('uses ls-remote --heads origin and treats tags-only and >1 MiB branch refs as non-failures (M4)', async () => {
    const oid = await rawGit([
      '--git-dir',
      bare,
      'rev-parse',
      'refs/heads/main',
    ]);
    await rawGit(['--git-dir', bare, 'update-ref', '-d', 'refs/heads/main']);
    await rawGit([
      '--git-dir',
      bare,
      'update-ref',
      'refs/tags/v1.0.0',
      oid.stdout.trim(),
    ]);
    expect(await check()).toBe('empty');
    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0].slice(-3)).toEqual([
      'ls-remote',
      '--heads',
      'origin',
    ]);

    // Simulated >1 MiB ls-remote --heads stdout with exit 0 via real GithubCommands.
    const bigLine = 'a'.repeat(40) + '\trefs/heads/branch\n';
    const bigChunk = Buffer.from(
      bigLine.repeat(Math.ceil((1024 * 1024 + 4096) / bigLine.length)),
    );
    const makeStream = (data: Buffer) =>
      (async function* () {
        if (data.length > 0) yield data;
      })();
    const { GithubCommands } = await import('./github-readiness');
    const ready = {
      kind: 'ready' as const,
      path: '/usr/bin/tool',
      version: '2.40.0',
      origin: 'user' as const,
      guard: {},
    };
    const cmds = new GithubCommands({
      lock: {
        acquireShared: async () => ({ release: jest.fn() }),
        acquireExclusive: jest.fn(),
      },
      gh: { resolve: async () => ready, invalidate: jest.fn() },
      git: { resolve: async () => ready, invalidate: jest.fn() },
      cwd: checkout,
      processes: {
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
        start: (req) => {
          const isLsRemote = req.args.includes('ls-remote');
          const isGetUrl = req.args.includes('get-url');
          const out = isLsRemote
            ? bigChunk
            : isGetUrl
              ? Buffer.from(REMOTE + '\n')
              : Buffer.alloc(0);
          return {
            stdout: makeStream(out),
            stderr: makeStream(Buffer.alloc(0)),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        },
      },
    });
    expect(
      await new GitAccess(cmds).check(context(), new AbortController().signal),
    ).toBe('verified');
  });

  it('returns setup-incomplete when failed synthetic gh changes helper configuration', async () => {
    failAuth = true;
    failGh = true;
    ghMutation = async () => config(globalConfig, 'credential.helper', 'cache');
    const result = await sut().answer(
      context(),
      'allow',
      new AbortController().signal,
    );
    expect(result).toBe('setup-incomplete');
    // The report never has the output of the command.
    expect(setupReport.mock.calls).toEqual([
      [{ result: 'refused', settings: 'changed' }],
    ]);
  });

  it('returns setup-incomplete when gh succeeds and Git still gets no sign-in', async () => {
    failAuth = true;
    ghMutation = async () =>
      config(
        globalConfig,
        'credential.https://github.com.helper',
        '!gh auth git-credential',
      );
    expect(
      await sut().answer(context(), 'allow', new AbortController().signal),
    ).toBe('setup-incomplete');
    expect(setupReport.mock.calls).toEqual([
      [{ result: 'ok', settings: 'changed' }],
    ]);
  });

  it('decline requires only the owner window and open question regardless of account generation or inactive checkout (N2)', async () => {
    const ctxChanged = context({
      activePath: () => null,
      currentAccount: () => ({ login: '', generation: 99 }),
    });
    expect(
      await sut().answer(ctxChanged, 'decline', new AbortController().signal),
    ).toBe('declined');
    expect(
      await sut().answer(
        context({ currentWindowId: () => 2 }),
        'decline',
        new AbortController().signal,
      ),
    ).toBe('inconclusive');
    expect(
      await sut().answer(
        context({ operationOpen: () => false }),
        'decline',
        new AbortController().signal,
      ),
    ).toBe('inconclusive');
  });
});
