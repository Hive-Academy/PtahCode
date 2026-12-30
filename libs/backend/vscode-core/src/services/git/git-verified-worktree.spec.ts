/** The private temp folder of a checked patch. The git calls are faked. */
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual('node:fs/promises');
  return { ...actual, rm: jest.fn(actual.rm) };
});

/** Jest gives each spec a copy of `process.env`, so `TMPDIR` has no effect. */
let temp: string;
jest.mock('node:os', () => {
  const actual = jest.requireActual('node:os');
  return { ...actual, tmpdir: () => temp ?? actual.tmpdir() };
});

const HOUR_MS = 60 * 60 * 1000;
const actualRm = jest.requireActual<typeof fsPromises>('node:fs/promises').rm;
const rm = jest.mocked(fsPromises.rm);
const systemTemp = os.tmpdir();
const posixTest = process.platform === 'win32' ? it.skip : it;

let base: string;
let repo: string;
let logger: { warn: jest.Mock };
let exec: jest.Mock;

beforeEach(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(systemTemp, 'verified-worktree-')),
  );
  temp = path.join(base, 'temp');
  repo = path.join(base, 'repo');
  fs.mkdirSync(temp);
  fs.mkdirSync(repo);
  logger = { warn: jest.fn() };
  exec = jest.fn(async (args: string[]) => ({
    stdout: args.includes('rev-parse')
      ? `${repo}/.git\n\n\n${repo}/.git/index\n`
      : args.includes('diff')
        ? 'example-patch'
        : '',
    stderr: '',
    exitCode: 0,
  }));
});
afterEach(() => {
  rm.mockReset();
  rm.mockImplementation(actualRm);
  fs.rmSync(base, { recursive: true, force: true });
});

/** Each load is the first use in a process. */
async function load(): Promise<
  typeof import('./git-verified-worktree').diffVerifiedWorktree
> {
  let loaded: typeof import('./git-verified-worktree') | undefined;
  await jest.isolateModulesAsync(async () => {
    loaded = await import('./git-verified-worktree');
  });
  if (!loaded) throw new Error('The module was not loaded.');
  return loaded.diffVerifiedWorktree;
}

async function diff(
  names: readonly string[],
  run?: Awaited<ReturnType<typeof load>>,
) {
  return (run ?? (await load()))(
    exec,
    repo,
    names.map((name) => ({ path: name, bytes: Buffer.from('text') })),
    { config: [], flags: [] },
    logger,
  );
}

describe('paths of a checked patch', () => {
  it.each([
    ['a', 'a/b'],
    ['a/b/c.md', 'a/b'],
  ])('refuses %s with %s before it writes', async (...names) => {
    await expect(diff(names)).rejects.toThrow('inside');
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it('accepts names that share only the start of a segment', async () => {
    await expect(diff(['a', 'ab/c'])).resolves.toMatchObject({ exitCode: 0 });
  });

  it.each(['win32', 'darwin'] as const)('ignores case on %s', async (os) => {
    const run = await load();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { ...platform, value: os });
    try {
      await expect(diff(['A', 'a/b'], run)).rejects.toThrow('inside');
    } finally {
      Object.defineProperty(process, 'platform', platform ?? {});
    }
  });
});

describe('removal of the temp folder', () => {
  it('retries, and logs a failure without a change of the result', async () => {
    rm.mockImplementation(async (target, options) => {
      if (options?.recursive) throw new Error('example-busy');
      return actualRm(target, options);
    });
    await expect(diff(['a'])).resolves.toMatchObject({
      stdout: 'example-patch',
    });
    expect(rm).toHaveBeenCalledWith(
      expect.stringContaining('ptah-diff-'),
      expect.objectContaining({ maxRetries: expect.any(Number) }),
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('keeps the original error', async () => {
    rm.mockImplementation(async (target, options) => {
      if (options?.recursive) throw new Error('example-busy');
      return actualRm(target, options);
    });
    const answer = exec.getMockImplementation();
    exec.mockImplementation(async (args: string[]) => {
      if (args.includes('diff')) throw new Error('example-git-error');
      return answer?.(args);
    });
    await expect(diff(['a'])).rejects.toThrow('example-git-error');
  });
});

describe('folders that an earlier process left', () => {
  function leave(name: string, age: number): string {
    const folder = path.join(temp, name);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'index'), 'text');
    const time = new Date(Date.now() - age);
    fs.utimesSync(folder, time, time);
    return folder;
  }

  it('removes only old folders of this use, once per process', async () => {
    const old = leave('ptah-diff-aaaaaa', 2 * HOUR_MS);
    const kept = [
      leave('ptah-diff-bbbbbb', HOUR_MS / 2),
      leave('my-ptah-diff-cccccc', 2 * HOUR_MS),
      leave('ptah-different', 2 * HOUR_MS),
    ];
    const plain = path.join(temp, 'ptah-diff-dddddd');
    fs.writeFileSync(plain, 'text');
    fs.utimesSync(plain, 1, 1);
    const run = await load();
    await diff(['a'], run);
    expect(fs.existsSync(old)).toBe(false);
    for (const entry of [...kept, plain])
      expect(fs.existsSync(entry)).toBe(true);

    const later = leave('ptah-diff-eeeeee', 2 * HOUR_MS);
    await diff(['a'], run);
    expect(fs.existsSync(later)).toBe(true);
  });

  posixTest('keeps a symbolic link and a folder of another user', async () => {
    const target = path.join(base, 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'file'), 'text');
    const link = path.join(temp, 'ptah-diff-aaaaaa');
    fs.symlinkSync(target, link);
    fs.lutimesSync(link, 1, 1);
    fs.utimesSync(target, 1, 1);
    await diff(['a']);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(target, 'file'))).toBe(true);

    const foreign = leave('ptah-diff-bbbbbb', 2 * HOUR_MS);
    const uid = jest
      .spyOn(process, 'getuid')
      .mockReturnValue(fs.statSync(foreign).uid + 1);
    try {
      await diff(['a']);
    } finally {
      uid.mockRestore();
    }
    expect(fs.existsSync(foreign)).toBe(true);
  });

  it('continues when an old folder cannot be removed', async () => {
    const old = leave('ptah-diff-aaaaaa', 2 * HOUR_MS);
    rm.mockImplementation(async (target, options) => {
      if (target === old) throw new Error('example-busy');
      return actualRm(target, options);
    });
    await expect(diff(['a'])).resolves.toMatchObject({ exitCode: 0 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('private git invocations', () => {
  it('disables fsmonitor before the subcommand for both private git calls', async () => {
    await diff(['a']);
    const privateCalls = exec.mock.calls
      .map(([args]) => args as string[])
      .filter((args) => args.includes('check-attr') || args.includes('diff'));
    expect(privateCalls).toHaveLength(2);
    for (const args of privateCalls) {
      const subcommand = args.findIndex(
        (arg) => arg === 'check-attr' || arg === 'diff',
      );
      const flag = args.indexOf('core.fsmonitor=false');
      expect(flag).toBeGreaterThan(0);
      expect(args[flag - 1]).toBe('-c');
      expect(flag).toBeLessThan(subcommand);
    }
  });
});

describe('verified entry kind checks', () => {
  it('allows a regular file when kind is file', async () => {
    fs.writeFileSync(path.join(repo, 'a'), 'text');
    const run = await load();
    await expect(
      run(
        exec,
        repo,
        [{ path: 'a', bytes: Buffer.from('text'), kind: 'file' }],
        { config: [], flags: [] },
        logger,
      ),
    ).resolves.toMatchObject({ exitCode: 0, stdout: 'example-patch' });
  });

  it('refuses when the reader saw a link, even if replaced by a regular file', async () => {
    fs.writeFileSync(path.join(repo, 'a'), 'text');
    const run = await load();
    await expect(
      run(
        exec,
        repo,
        [{ path: 'a', bytes: Buffer.from('text'), kind: 'link' }],
        { config: [], flags: [] },
        logger,
      ),
    ).rejects.toThrow('symbolic link');
    expect(fs.readdirSync(temp)).toEqual([]);
    const privateCalls = exec.mock.calls
      .map(([args]) => args as string[])
      .filter((args) => args.includes('check-attr') || args.includes('diff'));
    expect(privateCalls).toEqual([]);
  });

  posixTest(
    'refuses when a regular file was swapped to a symbolic link before readEntry',
    async () => {
      const secret = path.join(base, '.env');
      fs.writeFileSync(secret, 'example-secret-value');
      fs.symlinkSync(secret, path.join(repo, 'a'));
      const run = await load();
      await expect(
        run(
          exec,
          repo,
          [{ path: 'a', bytes: Buffer.from('text'), kind: 'file' }],
          { config: [], flags: [] },
          logger,
        ),
      ).rejects.toThrow('symbolic link');
      expect(fs.readdirSync(temp)).toEqual([]);
      const privateCalls = exec.mock.calls
        .map(([args]) => args as string[])
        .filter((args) => args.includes('check-attr') || args.includes('diff'));
      expect(privateCalls).toEqual([]);
    },
  );
});
