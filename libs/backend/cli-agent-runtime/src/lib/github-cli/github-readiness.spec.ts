import type {
  GhApiResult,
  GhResolution,
  GithubApiPort,
  OwnedProcess,
} from './github-ports';
import {
  GithubCommands,
  GithubReadiness,
  GithubAccount,
  credentialStorage,
  manualSignIn,
} from './github-readiness';

const ready: GhResolution = {
  kind: 'ready',
  path: '/tools/gh',
  origin: 'ptah',
  version: '2.108.0',
  guard: {},
};
const signal = new AbortController().signal;
const alice = { login: 'alice', nodeId: 'actor-a' };
function stream(value: string) {
  return (async function* () {
    yield Buffer.from(value);
  })();
}
function host(status: string, code = 0) {
  const end = Promise.resolve({ kind: 'closed' as const, code });
  const child: OwnedProcess = {
    stdout: stream(''),
    stderr: stream(status),
    end,
    stop: async () => 'confirmed',
  };
  const release = jest.fn();
  const resolver = () => ({
    resolve: jest.fn(async (): Promise<GhResolution> => ready),
    invalidate: jest.fn(),
  });
  return {
    processes: {
      start: jest.fn(() => child),
      terminateAll: jest.fn(),
      retryFenced: async () => 'confirmed' as const,
    },
    lock: {
      acquireShared: jest.fn(async () => ({ release })),
      acquireExclusive: jest.fn(),
    },
    gh: resolver(),
    git: resolver(),
    cwd: '/tools',
    release,
  };
}
function setup(user: GhApiResult<typeof alice>, status = '', code = 0) {
  const h = host(status, code);
  const api: Pick<GithubApiPort, 'identity'> = {
    identity: jest.fn(async () => user),
  };
  const commands = new GithubCommands(h);
  const account = new GithubAccount();
  const readiness = new GithubReadiness(commands, api, account, true);
  return { h, api, commands, account, readiness };
}
describe('GithubReadiness', () => {
  it('restricts Git processes to HTTPS transport', async () => {
    const h = host('');
    await new GithubCommands(h).run(
      'git',
      ['ls-remote', 'origin'],
      { signal },
      () => true,
    );
    expect(h.processes.start).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({ GIT_ALLOW_PROTOCOL: 'https' }),
      }),
    );
  });
  it.each([
    ['GNOME Keyring', 'system'],
    ['KWallet', 'system'],
    ['saved in plain text', 'plain-text'],
    ['/home/test/.config/gh/hosts.yml', 'plain-text'],
    ['other store', 'unknown'],
  ])('classifies storage %s', (message, kind) =>
    expect(credentialStorage(message)).toBe(kind),
  );

  it('quotes a path containing spaces and an apostrophe for each terminal', () => {
    expect(manualSignIn("/git tools/it's gh")).toEqual({
      posix: "'/git tools/it'\\''s gh' auth login --hostname github.com --web",
      powershell:
        "& '/git tools/it''s gh' auth login --hostname github.com --web",
    });
  });

  it('checks Git and gh independently and returns only account and storage facts', async () => {
    const f = setup(
      { kind: 'ok', value: alice },
      'Account stored in KWallet\nunrelated output',
    );
    f.h.git.resolve.mockResolvedValue({ kind: 'missing' });
    const snapshot = await f.readiness.check(signal);
    expect(snapshot).toMatchObject({
      accountGeneration: 1,
      git: { state: 'missing' },
      cli: { state: 'ready' },
      account: { state: 'signed-in', login: 'alice', storage: 'system' },
    });
    expect(JSON.stringify(snapshot)).not.toContain('unrelated');
    expect(f.h.processes.start).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ['auth', 'status', '--hostname', 'github.com', '--active'],
      }),
    );
  });
  it.each([
    [{ kind: 'http', status: 401 }, '', 'signed-out'],
    [
      { kind: 'http', status: 503 },
      'not logged into any GitHub hosts',
      'check-failed',
    ],
    [{ kind: 'network' }, 'no route to host', 'check-failed'],
    [
      { kind: 'network' },
      'You are not logged into any GitHub hosts.',
      'signed-out',
    ],
  ] as const)(
    'distinguishes %j with status output %s',
    async (user, status, expected) => {
      expect(
        (await setup(user, status, 1).readiness.check(signal)).account.state,
      ).toBe(expected);
    },
  );
  it('invalidates A to B to A, lost verification and sign-out', async () => {
    const f = setup({ kind: 'ok', value: alice });
    f.account.observe(alice);
    f.account.observe({ login: 'bob', nodeId: 'actor-b' });
    f.account.observe(alice);
    expect(f.account.generation).toBe(3);
    f.account.observe(null);
    expect(f.account.generation).toBe(4);
    f.account.observe(alice);
    expect(await f.readiness.signOut(signal)).toBe(true);
    expect(f.account.actor).toBeNull();
    expect(f.h.processes.start).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ['auth', 'logout', '--hostname', 'github.com', '--user', 'alice'],
      }),
    );
  });
  it('ignores a readiness response from a superseded account generation', async () => {
    const f = setup({ kind: 'ok', value: alice });
    const pending = f.readiness.check(signal);
    f.account.observe({ login: 'bob', nodeId: 'actor-b' });
    expect(await pending).toMatchObject({
      accountGeneration: 0,
      account: { state: 'check-failed' },
    });
    expect(f.account.actor?.login).toBe('bob');
  });
});

describe('GithubCommands', () => {
  it('retains the lease after an unconfirmed stop and a late close until explicit stop succeeds', async () => {
    const h = host('');
    let close!: (result: Awaited<OwnedProcess['end']>) => void;
    let launched!: () => void;
    const started = new Promise<void>((resolve) => {
      launched = resolve;
    });
    const stop = jest
      .fn<ReturnType<OwnedProcess['stop']>, []>()
      .mockResolvedValueOnce('unconfirmed')
      .mockResolvedValue('confirmed');
    h.processes.start.mockImplementation(() => {
      launched();
      return {
        stdout: stream(''),
        stderr: stream(''),
        end: new Promise((resolve) => {
          close = resolve;
        }),
        stop,
      };
    });
    const commands = new GithubCommands(h);
    const controller = new AbortController();
    const run = commands.run(
      'gh',
      ['auth', 'status'],
      { signal: controller.signal },
      () => true,
    );
    await started;
    controller.abort();
    expect(await run).toEqual({ kind: 'stop-failed' });
    close({ kind: 'closed', code: 0 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.release).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(await commands.retryStop()).toBe(true);
    expect(h.release).toHaveBeenCalledTimes(1);
  });
  it('drains both streams and rejects oversized output before invoking a parser', async () => {
    const h = host('oversized diagnostics');
    const parse = jest.fn();
    const commands = new GithubCommands(h);
    expect(
      await commands.run('git', ['--version'], { signal, limit: 3 }, parse),
    ).toEqual({ kind: 'unreadable' });
    expect(parse).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledTimes(1);
  });
  it('invalidates the resolver and retries a definite guard refusal on a read', async () => {
    const h = host('');
    h.processes.start.mockReturnValueOnce({
      stdout: stream(''),
      stderr: stream(''),
      end: Promise.resolve({ kind: 'not-started', errorCode: 'ELAUNCHGUARD' }),
      stop: async () => 'confirmed',
    });
    const commands = new GithubCommands(h);
    expect(
      await commands.run('gh', ['--version'], { signal }, () => true),
    ).toEqual({ kind: 'ok', value: true });
    expect(h.gh.invalidate).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenCalledTimes(2);
  });
  it('allows stdout overflow when allowStdoutOverflow is set (M4)', async () => {
    const h = host('');
    h.processes.start.mockReturnValueOnce({
      stdout: stream('0123456789abcdef'),
      stderr: stream(''),
      end: Promise.resolve({ kind: 'closed', code: 0 }),
      stop: async () => 'confirmed',
    });
    const commands = new GithubCommands(h);
    expect(
      await commands.run(
        'git',
        ['ls-remote', '--heads', 'origin'],
        { signal, limit: 4, allowStdoutOverflow: true },
        (stdout, _stderr, code) => ({
          code,
          nonEmpty: stdout.trim().length > 0,
        }),
      ),
    ).toEqual({ kind: 'ok', value: { code: 0, nonEmpty: true } });
  });
});
