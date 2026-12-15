import { resolve } from 'node:path';
import {
  CodexAccountLoginClient,
  type CodexAccountLoginProcess,
} from './codex-account-login-client';
import {
  CodexHomeMismatchError,
  CodexProcessFailureError,
  type CodexAppServerHandlers,
} from './codex-app-server-process';

const home = resolve('login-home');
const apiKey = 'private-codex-api-key-value';

interface FakeOptions {
  startError?: Error;
  verifiedHome?: string | null;
  requestError?: Error;
  closeError?: Error;
}

interface SentRequest {
  method: string;
  params: unknown;
  timeoutMs: number | undefined;
}

function fakeProcess(options: FakeOptions = {}) {
  const requests: SentRequest[] = [];
  let started = false;
  const close = jest.fn<Promise<void>, []>(async () => {
    if (options.closeError) throw options.closeError;
  });
  const process: CodexAccountLoginProcess = {
    get verifiedCodexHome() {
      if (!started) return undefined;
      return options.verifiedHome === null
        ? undefined
        : (options.verifiedHome ?? home);
    },
    start: jest.fn(async () => {
      if (options.startError) throw options.startError;
      started = true;
    }),
    close,
    request: jest.fn(
      async (method: string, params: unknown, timeoutMs?: number) => {
        requests.push({ method, params, timeoutMs });
        if (options.requestError) throw options.requestError;
        return method === 'account/login/start' ? { type: 'apiKey' } : {};
      },
    ) as unknown as CodexAccountLoginProcess['request'],
  };
  return { process, requests, close };
}

function harness(options: FakeOptions = {}, timeoutMs = 1_000) {
  const created: ReturnType<typeof fakeProcess>[] = [];
  const homes: string[] = [];
  const handlers: CodexAppServerHandlers[] = [];
  const client = new CodexAccountLoginClient((requestedHome, h) => {
    homes.push(requestedHome);
    handlers.push(h);
    const fake = fakeProcess(options);
    created.push(fake);
    return fake.process;
  }, timeoutMs);
  return { client, created, homes, handlers };
}

describe('CodexAccountLoginClient', () => {
  describe('loginWithApiKey', () => {
    it('refuses a blank saved key before creating a process', async () => {
      const h = harness();
      await expect(h.client.loginWithApiKey(home, '  ')).resolves.toEqual({
        ok: false,
        stage: 'request',
      });
      expect(h.homes).toEqual([]);
    });

    it.each(['', 'relative', home + '\0'])(
      'refuses an unresolved requested home before creating a process (case %#)',
      async (invalid) => {
        const h = harness();
        await expect(h.client.loginWithApiKey(invalid, apiKey)).resolves.toEqual({
          ok: false,
          stage: 'home',
        });
        expect(h.homes).toEqual([]);
      },
    );

    it('sends account/login/start with the apiKey variant on the requested home, then closes', async () => {
      const h = harness({}, 2_500);

      await expect(h.client.loginWithApiKey(home, apiKey)).resolves.toEqual({
        ok: true,
      });

      expect(h.homes).toEqual([home]);
      expect(h.created).toHaveLength(1);
      expect(h.created[0].requests).toEqual([
        {
          method: 'account/login/start',
          params: { type: 'apiKey', apiKey },
          timeoutMs: 2_500,
        },
      ]);
      expect(h.created[0].process.start).toHaveBeenCalledTimes(1);
      expect(h.created[0].close).toHaveBeenCalledTimes(1);
    });

    it('rejects server-initiated requests and ignores notifications', async () => {
      const h = harness();
      await h.client.loginWithApiKey(home, apiKey);

      expect(() =>
        h.handlers[0].onNotification({
          method: 'account/updated',
          params: { authMode: null, planType: null },
        } as Parameters<CodexAppServerHandlers['onNotification']>[0]),
      ).not.toThrow();
      await expect(
        h.handlers[0].onRequest(
          {} as Parameters<CodexAppServerHandlers['onRequest']>[0],
          new AbortController().signal,
        ),
      ).rejects.toThrow('Unexpected Codex login App Server request');
    });
  });

  describe('logout', () => {
    it('sends account/logout without params on the requested home, then closes', async () => {
      const h = harness({}, 3_000);

      await expect(h.client.logout(home)).resolves.toEqual({ ok: true });

      expect(h.homes).toEqual([home]);
      expect(h.created[0].requests).toEqual([
        { method: 'account/logout', params: undefined, timeoutMs: 3_000 },
      ]);
      expect(h.created[0].close).toHaveBeenCalledTimes(1);
    });
  });

  describe.each([
    ['loginWithApiKey', (c: CodexAccountLoginClient) => c.loginWithApiKey(home, apiKey)],
    ['logout', (c: CodexAccountLoginClient) => c.logout(home)],
  ] as const)('%s failure stages', (_name, call) => {
    it('maps a process that cannot be built to the start stage', async () => {
      const client = new CodexAccountLoginClient(() => {
        throw new Error(`profile failed for ${apiKey}`);
      });

      await expect(call(client)).resolves.toEqual({ ok: false, stage: 'start' });
    });

    it.each([
      [new Error('spawn failed'), 'start'],
      [new CodexProcessFailureError('exited'), 'start'],
      [new CodexHomeMismatchError(), 'home'],
    ] as const)(
      'maps a start failure (%p) to the %s stage and still closes',
      async (error, stage) => {
        const h = harness({ startError: error });

        await expect(call(h.client)).resolves.toEqual({ ok: false, stage });

        expect(h.created[0].requests).toEqual([]);
        expect(h.created[0].close).toHaveBeenCalledTimes(1);
      },
    );

    it('refuses to send when the process opened a different home', async () => {
      const h = harness({ verifiedHome: resolve('other-home') });

      await expect(call(h.client)).resolves.toEqual({ ok: false, stage: 'home' });

      expect(h.created[0].requests).toEqual([]);
      expect(h.created[0].close).toHaveBeenCalledTimes(1);
    });

    it.each([null, 'relative', home + '\0'])(
      'refuses missing or invalid verified homes (case %#)',
      async (verifiedHome) => {
        const h = harness({ verifiedHome });

        await expect(call(h.client)).resolves.toEqual({ ok: false, stage: 'home' });

        expect(h.created[0].requests).toEqual([]);
        expect(h.created[0].close).toHaveBeenCalledTimes(1);
      },
    );

    it('maps a rejected JSON-RPC request to the request stage and still closes', async () => {
      const h = harness({
        requestError: new Error(`rejected request carrying ${apiKey}`),
      });

      const result = await call(h.client);

      expect(result).toEqual({ ok: false, stage: 'request' });
      expect(JSON.stringify(result)).not.toContain(apiKey);
      expect(h.created[0].requests).toHaveLength(1);
      expect(h.created[0].close).toHaveBeenCalledTimes(1);
    });

    it('keeps its answer when close rejects', async () => {
      const h = harness({ closeError: new Error('close failed') });

      await expect(call(h.client)).resolves.toEqual({ ok: true });
      expect(h.created[0].close).toHaveBeenCalledTimes(1);
    });

    it('keeps the failure stage when close also rejects', async () => {
      const h = harness({
        requestError: new Error('rejected'),
        closeError: new Error('close failed'),
      });

      await expect(call(h.client)).resolves.toEqual({
        ok: false,
        stage: 'request',
      });
    });
  });

  it('never echoes the key in any result', async () => {
    const results = await Promise.all([
      harness().client.loginWithApiKey(home, apiKey),
      harness({ startError: new Error(apiKey) }).client.loginWithApiKey(
        home,
        apiKey,
      ),
      harness({ verifiedHome: resolve('elsewhere') }).client.loginWithApiKey(
        home,
        apiKey,
      ),
      harness({ requestError: new Error(apiKey) }).client.loginWithApiKey(
        home,
        apiKey,
      ),
    ]);

    expect(results.map((result) => result.ok)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    for (const result of results)
      expect(JSON.stringify(result)).not.toContain(apiKey);
  });
});
