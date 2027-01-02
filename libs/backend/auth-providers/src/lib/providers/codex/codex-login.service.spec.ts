import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type {
  ProcessSpawnRequest,
  SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import { bindCodexSpawnGate } from '@ptah-extension/codex-runtime';
import type { CodexLoginState } from '@ptah-extension/shared';
import {
  CODEX_LOGIN_KILL_TIMEOUT_MS,
  CodexLoginService,
  extractSignInUrl,
  validateSignInUrl,
} from './codex-login.service';

class FakeChild extends EventEmitter implements SpawnedProcessHandle {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly killed = false;
  readonly exitCode = null;
  readonly pid = 777;
  whenSpawned: Promise<number | null> = Promise.resolve(777);
  kill = jest.fn(() => true);
}

const selection = {
  selected: {
    path: '/selected/codex',
    source: 'bundled' as const,
    version: '0.165.0',
    reason: 'test',
  },
};
const tick = async (): Promise<void> => {
  for (let i = 0; i < 3; i++)
    await new Promise<void>((resolve) => setImmediate(resolve));
};

describe('CodexLoginService', () => {
  let child: FakeChild;
  let requests: ProcessSpawnRequest[];
  let states: CodexLoginState[];
  let logs: string[];
  let openExternal: jest.Mock<Promise<boolean>, [string]>;
  let killTree: jest.Mock<Promise<void>, [number]>;
  let choose: jest.Mock<Promise<typeof selection>, []>;
  let login: CodexLoginService;
  let onSignedIn: jest.Mock;

  beforeEach(() => {
    child = new FakeChild();
    requests = [];
    states = [];
    logs = [];
    openExternal = jest.fn<Promise<boolean>, [string]>(async () => true);
    killTree = jest.fn<Promise<void>, [number]>(async () => undefined);
    choose = jest.fn(async () => selection);
    onSignedIn = jest.fn();
    login = new CodexLoginService({
      onSignedIn,
      selection: choose,
      codexAuth: {
        clearCache: jest.fn(),
        getSignInOutcome: jest.fn(async () => 'signed-in' as const),
      },
      spawner: {
        spawnProcess: (request) => {
          requests.push(request);
          return child;
        },
      },
      userInteraction: { openExternal },
      logger: {
        info: (message) => {
          logs.push(message);
        },
        warn: (message) => {
          logs.push(message);
        },
      },
      environment: {
        ANTHROPIC_API_KEY: 'secret',
        OPENAI_API_KEY: 'ambient-sentinel',
        codex_api_key: 'ambient-sentinel',
        BROWSER: 'host-browser',
        CODEX_HOME: '/test/home',
      },
      platform: 'linux',
      fileExists: async (path) => path === '/usr/bin/true',
      killTree,
    });
  });

  it('spawns selected binary with fixed arguments and a clean environment', async () => {
    expect((await login.start({}, (state) => states.push(state))).status).toBe(
      'running',
    );
    expect(requests[0].command).toBe('/selected/codex');
    expect(requests[0].args).toEqual(['login']);
    expect(requests[0].env['BROWSER']).toBe('/usr/bin/true');
    expect(requests[0].env['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(requests[0].env['CODEX_HOME']).toBe('/test/home');
    await login.dispose();
  });

  it('never spawns while the host spawn gate refuses', async () => {
    const release = bindCodexSpawnGate(() => {
      throw new Error('desktop grant active');
    });
    try {
      const state = await login.start({}, (next) => states.push(next));
      expect(state.status).toBe('failed');
      // The refusal keeps its own text, not the generic start failure.
      expect(state.error).toBe('desktop grant active');
      expect(requests).toHaveLength(0);
    } finally {
      release();
      await login.dispose();
    }
  });

  it('spawns when the host spawn gate passes', async () => {
    const release = bindCodexSpawnGate(() => undefined);
    try {
      await login.start({}, (state) => states.push(state));
      expect(requests).toHaveLength(1);
    } finally {
      release();
      await login.dispose();
    }
  });

  it.each(['browser', 'device'] as const)(
    'opens a synthetic sign-in URL once in %s mode',
    async (mode) => {
      await login.start({ mode }, (state) => states.push(state));
      expect(JSON.stringify(requests)).not.toContain('ambient-sentinel');
      expect(requests[0].args).toEqual(
        mode === 'device' ? ['login', '--device-auth'] : ['login'],
      );
      child.stdout.write(
        'Starting local login server on http://localhost:1455.\n',
      );
      child.stdout.write(
        'If your browser did not open, navigate to this URL to authenticate:\n',
      );
      child.stderr.write(
        'https://auth.example.test/oauth/authorize?x=1\nABCD-12345\n',
      );
      await tick();
      expect(openExternal).toHaveBeenCalledTimes(1);
      expect(states.at(-1)).toMatchObject({
        status: 'awaiting-user',
        browserOpened: true,
        userCode: 'ABCD-12345',
      });
      expect(JSON.stringify(states)).not.toContain(
        'Starting local login server',
      );
      expect(logs.join(' ')).not.toContain('https://');
      await login.dispose();
    },
  );

  it('rejects unsafe and oversized URL candidates, then takes the first valid URL', () => {
    expect(validateSignInUrl('http://host.test')).toBeUndefined();
    expect(validateSignInUrl('https://user:pw@host.test')).toBeUndefined();
    expect(
      validateSignInUrl('https://host.test/' + 'a'.repeat(4097)),
    ).toBeUndefined();
    expect(
      extractSignInUrl(
        'https://user:pw@host.test/x https://auth.example.test/ok',
      ),
    ).toBe('https://auth.example.test/ok');
    expect(
      extractSignInUrl(
        'https://host.test/' +
          'a'.repeat(4097) +
          ' https://auth.example.test/ok',
      ),
    ).toBe('https://auth.example.test/ok');
  });

  it('keeps awaiting user when browser open throws', async () => {
    openExternal.mockRejectedValueOnce(new Error('private output'));
    await login.start({}, (state) => states.push(state));
    child.stdout.write('https://auth.example.test/ok\n');
    await tick();
    expect(states.at(-1)).toMatchObject({
      status: 'awaiting-user',
      browserOpened: false,
    });
    expect(logs.join(' ')).not.toContain('private output');
    await login.dispose();
  });

  it('stays running without an HTTPS URL and records a false browser result', async () => {
    await login.start({}, (state) => states.push(state));
    child.stdout.write(
      'Starting local login server on http://localhost:1455.\n',
    );
    await tick();
    expect(states.at(-1)?.status).toBe('running');
    expect(openExternal).not.toHaveBeenCalled();
    openExternal.mockResolvedValueOnce(false);
    child.stderr.write('https://auth.example.test/ok\n');
    await tick();
    expect(states.at(-1)).toMatchObject({
      status: 'awaiting-user',
      browserOpened: false,
    });
    await login.dispose();
  });

  it('invalidates the child home before reporting success', async () => {
    let invalidatedOnSuccess = false;
    await login.start({}, (state) => {
      if (state.status === 'succeeded') {
        invalidatedOnSuccess = onSignedIn.mock.calls.length === 1;
      }
      states.push(state);
    });
    child.emit('close', 0);
    await tick();
    expect(states.at(-1)?.status).toBe('succeeded');
    expect(invalidatedOnSuccess).toBe(true);
    expect(onSignedIn).toHaveBeenCalledWith('/test/home');
  });

  it('maps process exit to fixed failure copy without leaking output', async () => {
    await login.start({}, (state) => states.push(state));
    child.stdout.write('secret token in output\n');
    child.emit('close', 1, null);
    await tick();
    expect(states.at(-1)).toMatchObject({
      status: 'failed',
      errorCode: 'exited',
      exitCode: 1,
    });
    expect(JSON.stringify(states) + logs.join(' ')).not.toContain(
      'secret token',
    );
  });

  it('flushes a trailing sign-in URL on close', async () => {
    await login.start({}, (state) => states.push(state));
    child.stdout.write('https://auth.example.test/finish');
    child.emit('close', 1, null);
    expect(
      states.some(
        (state) => state.verificationUrl === 'https://auth.example.test/finish',
      ),
    ).toBe(true);
  });

  it.each(['spawn', 'kill'] as const)(
    'bounds a hung %s operation and directly kills the child',
    async (hanging) => {
      jest.useFakeTimers();
      try {
        if (hanging === 'spawn')
          child.whenSpawned = new Promise<number | null>(() => undefined);
        if (hanging === 'kill')
          killTree.mockImplementation(() => new Promise<void>(() => undefined));
        const firstChild = child;
        const started = login.start({}, (state) => states.push(state));
        if (hanging === 'kill') await started;
        else await jest.advanceTimersByTimeAsync(0);
        login.cancel();
        await jest.advanceTimersByTimeAsync(CODEX_LOGIN_KILL_TIMEOUT_MS);
        expect(firstChild.kill).toHaveBeenCalledWith('SIGKILL');
        if (hanging === 'spawn') {
          child = new FakeChild();
          await expect(
            login.start({}, (state) => states.push(state)),
          ).resolves.toMatchObject({ status: 'running' });
          expect(requests).toHaveLength(2);
        }
        await expect(login.dispose()).resolves.toBeUndefined();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('waits for a cancelled child to be killed before spawning a retry', async () => {
    await login.start({}, (state) => states.push(state));
    let releaseKill!: () => void;
    killTree.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseKill = resolve;
        }),
    );
    login.cancel();
    child = new FakeChild();
    const retry = login.start({}, (state) => states.push(state));
    await Promise.resolve();
    expect(requests).toHaveLength(1);
    releaseKill();
    expect((await retry).status).toBe('running');
    expect(requests).toHaveLength(2);
    await login.dispose();
  });

  it('does not retry a different executable when selection fails', async () => {
    choose.mockRejectedValueOnce(new Error('selection unavailable'));
    expect(await login.start({}, (state) => states.push(state))).toMatchObject({
      status: 'failed',
      errorCode: 'unavailable',
    });
    expect(requests).toHaveLength(0);
    expect(logs.join(' ')).not.toContain('selection unavailable');
  });

  it('returns cancelled if cancellation lands in the PID resolution tick', async () => {
    let resolvePid!: (pid: number | null) => void;
    child.whenSpawned = new Promise((resolve) => {
      resolvePid = resolve;
    });
    const start = login.start({}, (state) => states.push(state));
    await tick();
    resolvePid(777);
    login.cancel();
    expect((await start).status).toBe('cancelled');
    expect(states.at(-1)?.status).toBe('cancelled');
    expect(states.filter((state) => state.status === 'cancelled')).toHaveLength(
      1,
    );
    expect(states.findIndex((state) => state.status === 'running')).toBe(-1);
  });

  it('disposes during selection without spawning', async () => {
    let resolveSelection!: (value: typeof selection) => void;
    choose.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSelection = resolve;
      }),
    );
    const start = login.start({}, (state) => states.push(state));
    await login.dispose();
    resolveSelection(selection);
    expect((await start).status).toBe('cancelled');
    expect(requests).toHaveLength(0);
    expect(states.filter((state) => state.status === 'cancelled')).toHaveLength(
      1,
    );
  });

  it('disposes a running child once even if killTree rejects and close follows', async () => {
    killTree.mockRejectedValueOnce(new Error('kill failed'));
    await login.start({}, (state) => states.push(state));
    await expect(login.dispose()).resolves.toBeUndefined();
    child.emit('close', 1, null);
    expect(killTree).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(states.filter((state) => state.status === 'cancelled')).toHaveLength(
      1,
    );
    expect(login.isActive()).toBe(false);
    expect((await login.start({}, (state) => states.push(state))).status).toBe(
      'cancelled',
    );
    expect(requests).toHaveLength(1);
  });
});

describe('CodexLoginService API-key sign-in', () => {
  const home = '/test/codex-home';
  const apiKey = 'private-codex-key';

  type LoginResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly stage: 'start' | 'home' | 'request' };

  function makeService(withClient = true) {
    const logger = { info: jest.fn(), warn: jest.fn() };
    const spawnProcess = jest.fn();
    const clearCache = jest.fn();
    const onSignedIn = jest.fn();
    const apiKeyLogin = {
      loginWithApiKey: jest.fn<Promise<LoginResult>, [string, string]>(
        async () => ({ ok: true }),
      ),
      logout: jest.fn<Promise<LoginResult>, [string]>(async () => ({
        ok: true,
      })),
    };
    const service = new CodexLoginService({
      onSignedIn,
      selection: jest.fn(async () => selection),
      codexAuth: {
        clearCache,
        getSignInOutcome: jest.fn(async () => 'signed-in' as const),
      },
      spawner: { spawnProcess },
      userInteraction: { openExternal: jest.fn(async () => true) },
      logger,
      platform: 'linux',
      ...(withClient && { apiKeyLogin }),
    });
    return {
      service,
      clearCache,
      onSignedIn,
      apiKeyLogin,
      logger,
      spawnProcess,
    };
  }

  it('refuses blank credentials and activation after disposal before dispatch', async () => {
    const h = makeService();
    expect((await h.service.loginWithApiKey(home, '  ')).success).toBe(false);
    await h.service.dispose();
    expect((await h.service.loginWithApiKey(home, apiKey)).success).toBe(false);
    expect(h.apiKeyLogin.loginWithApiKey).not.toHaveBeenCalled();
    expect(h.onSignedIn).not.toHaveBeenCalled();
  });

  it('contains a rejected native request without logging or falling back', async () => {
    const h = makeService();
    h.apiKeyLogin.loginWithApiKey.mockRejectedValueOnce(new Error(apiKey));

    const result = await h.service.loginWithApiKey(home, apiKey);

    expect(result).toEqual({
      success: false,
      error: 'Codex rejected the request.',
    });
    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(h.logger.info).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
    expect(h.spawnProcess).not.toHaveBeenCalled();
    expect(h.apiKeyLogin.logout).not.toHaveBeenCalled();
    expect(h.clearCache).not.toHaveBeenCalled();
    expect(h.onSignedIn).not.toHaveBeenCalled();
  });

  it.each(['loginWithApiKey', 'logout'] as const)(
    '%s reports unavailable without an API-key login client',
    async (method) => {
      const h = makeService(false);
      const result =
        method === 'logout'
          ? await h.service.logout(home)
          : await h.service.loginWithApiKey(home, apiKey);

      expect(result).toEqual({
        success: false,
        error: 'Codex API-key sign-in is unavailable.',
      });
      expect(h.clearCache).not.toHaveBeenCalled();
      expect(h.onSignedIn).not.toHaveBeenCalled();
    },
  );

  it('loginWithApiKey delegates, clears the auth cache and reports sign-in on the home', async () => {
    const h = makeService();

    await expect(h.service.loginWithApiKey(home, apiKey)).resolves.toEqual({
      success: true,
    });

    expect(h.apiKeyLogin.loginWithApiKey).toHaveBeenCalledWith(home, apiKey);
    expect(h.clearCache).toHaveBeenCalledTimes(1);
    expect(h.clearCache).toHaveBeenCalledWith();
    expect(h.onSignedIn).toHaveBeenCalledWith(home);
  });

  it('logout delegates and clears the auth cache without reporting sign-in', async () => {
    const h = makeService();

    await expect(h.service.logout(home)).resolves.toEqual({ success: true });

    expect(h.apiKeyLogin.logout).toHaveBeenCalledWith(home);
    expect(h.clearCache).toHaveBeenCalledTimes(1);
    expect(h.onSignedIn).not.toHaveBeenCalled();
  });

  it.each([
    ['start', 'Could not start the Codex App Server to send the key.'],
    [
      'home',
      'The Codex App Server opened a different Codex home than requested.',
    ],
    ['request', 'Codex rejected the request.'],
  ] as const)(
    'maps the %s failure stage to fixed copy for login and logout',
    async (stage, error) => {
      const h = makeService();
      h.apiKeyLogin.loginWithApiKey.mockResolvedValueOnce({ ok: false, stage });
      h.apiKeyLogin.logout.mockResolvedValueOnce({ ok: false, stage });

      const login = await h.service.loginWithApiKey(home, apiKey);
      const logout = await h.service.logout(home);

      expect(login).toEqual({ success: false, error });
      expect(logout).toEqual({ success: false, error });
      expect(JSON.stringify(login)).not.toContain(apiKey);
      expect(h.clearCache).not.toHaveBeenCalled();
      expect(h.onSignedIn).not.toHaveBeenCalled();
    },
  );
});
