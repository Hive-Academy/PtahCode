import 'reflect-metadata';
import { resolve } from 'node:path';
import {
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
} from '@ptah-extension/codex-runtime';
import type {
  CodexAccountProbeResult,
  CodexHomeAuthEvent,
} from '@ptah-extension/codex-runtime';
import {
  CodexHomeAuthService,
  resolveCodexHome,
} from './codex-home-auth.service';

describe('CodexHomeAuthService', () => {
  const home = resolve('test-codex-home');
  const probe = jest.fn<
    Promise<CodexAccountProbeResult>,
    [string, { refresh?: boolean }?]
  >();
  const clearCache = jest.fn();
  const watch = jest.fn(() => ({ dispose: jest.fn() }));
  const owner = new CodexHomeAuthService(() => ({ probe, clearCache, watch }));
  const auth = owner.forHome(home);
  const metadata = { source: 'provider-cli', checkedAt: 1 } as const;

  beforeEach(() => jest.clearAllMocks());

  it.each([
    [{ ...metadata, status: 'signed-out' }, 'signed-out', undefined, false],
    [{ ...metadata, status: 'signed-in' }, 'unreadable', undefined, false],
    [
      { ...metadata, status: 'signed-in', account: { type: 'apiKey' } },
      'signed-in',
      'api-key',
      false,
    ],
    [
      {
        ...metadata,
        status: 'signed-in',
        account: { type: 'chatgpt', planType: 'plus' },
      },
      'signed-in',
      'subscription',
      true,
    ],
    [
      { ...metadata, status: 'unavailable', stage: 'request' },
      'unreadable',
      undefined,
      false,
    ],
    [{ ...metadata, status: 'timeout' }, 'unreadable', undefined, false],
  ] satisfies Array<
    [CodexAccountProbeResult, string, string | undefined, boolean]
  >)(
    'derives sign-in and billing from %j',
    async (snapshot, outcome, mode, authenticated) => {
      probe.mockResolvedValue(snapshot);
      await expect(auth.getSignInOutcome()).resolves.toBe(outcome);
      expect(probe).toHaveBeenLastCalledWith(home, { refresh: true });
      await expect(auth.getBillingMode()).resolves.toBe(mode);
      await expect(auth.isAuthenticated()).resolves.toBe(authenticated);
      await expect(auth.getTokenStatus()).resolves.toEqual({
        authenticated,
        stale: false,
        ...(outcome === 'unreadable' ? { unavailable: true } : {}),
      });
    },
  );

  it('invalidates the selected home', () => {
    auth.clearCache();
    expect(clearCache).toHaveBeenCalledWith(home);
  });

  it('resolves the configured home relative to the host cwd', () => {
    expect(resolveCodexHome({ CODEX_HOME: ' test-codex-home ' })).toBe(home);
  });
});

describe('Codex payer admission', () => {
  const home = resolve('home-a');
  const other = resolve('home-b');
  const metadata = { source: 'provider-cli', checkedAt: 1 } as const;
  const api = {
    ...metadata,
    status: 'signed-in',
    account: { type: 'apiKey' },
  } as const;
  const chat = { ...api, account: { type: 'chatgpt' } } as const;

  function setup() {
    let data: unknown;
    const storage = {
      get: <T>() => data as T,
      update: jest.fn(async (_key: string, value: unknown) => {
        data = value;
      }),
      keys: () => [],
    };
    const probe = jest
      .fn<Promise<CodexAccountProbeResult>, []>()
      .mockResolvedValue(api);
    let notify: () => void = () => undefined;
    const watch = jest.fn(
      (path: string, listener: (event: CodexHomeAuthEvent) => void) => {
        notify = () => listener({ home: path, generation: 1, kind: 'changed' });
        return { dispose: jest.fn() };
      },
    );
    const keys = {
      status: jest
        .fn<Promise<{ status: 'saved' | 'missing' | 'unreadable' }>, []>()
        .mockResolvedValue({ status: 'saved' }),
      revision: jest.fn(() => 0),
    };
    const create = () =>
      new CodexHomeAuthService(
        () => ({ probe, watch, clearCache: jest.fn() }),
        storage,
        () => keys,
      );
    const owner = create();
    const activate = async (path = home) =>
      owner.transition(
        path,
        (await owner.snapshot(path)).revision,
        'activate',
        async () => true,
      );
    return {
      owner,
      probe,
      keys,
      storage,
      activate,
      create,
      notify: () => notify(),
    };
  }

  it.each(['chatgpt', 'save', 'delete', 'activate'] as const)(
    'restricts completion evidence to the current ChatGPT home during %s',
    async (action) => {
      const { owner, probe } = setup();
      const auth = owner.forHome(home);
      const before = await owner.snapshot(home);
      const perform = jest.fn(async () => {
        probe.mockResolvedValue(chat);
        expect(await auth.getSignInOutcome()).toBe(
          action === 'chatgpt' ? 'signed-in' : 'unreadable',
        );
        expect(await owner.forHome(other).getSignInOutcome()).toBe(
          'unreadable',
        );
        expect(await owner.admit(home, 'openai-codex')).toBe(false);
        expect(await auth.isAuthenticated()).toBe(false);
        expect((await auth.getTokenStatus()).authenticated).toBe(false);
        expect(await owner.snapshot(home)).toMatchObject({
          busy: true,
          revision: before.revision,
        });
        probe.mockResolvedValue(api);
        expect(await auth.getSignInOutcome()).toBe('unreadable');
        if (action === 'chatgpt') {
          expect(probe).toHaveBeenLastCalledWith(home, { refresh: true });
          probe.mockRejectedValueOnce(new Error('sentinel-probe'));
          expect(await auth.getSignInOutcome()).toBe('unreadable');
          probe.mockResolvedValue({ ...metadata, status: 'signed-out' });
          expect(await auth.getSignInOutcome()).toBe('signed-out');
          probe.mockResolvedValue(chat);
        }
        return true;
      });
      // The transition converts a thrown callback (including assertions) to false.
      expect(
        await owner.transition(home, before.revision, action, perform),
      ).toBe(true);
      expect(perform).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['owned', 'changed', 'replaced', 'failed'] as const)(
    'keeps deletion committed and guards the single logout (%s)',
    async (scenario) => {
      const { owner, activate, keys, probe, storage } = setup();
      await activate();
      const original = storage.get<{ homes: unknown }>();
      const before = await owner.snapshot(home);
      const logout = jest.fn(async () => {
        if (scenario === 'failed') throw new Error('sentinel-store');
        probe.mockResolvedValue({ ...metadata, status: 'signed-out' });
        return true;
      });
      const deleted = jest.fn(async () => {
        keys.revision.mockReturnValue(1);
        keys.status.mockResolvedValue({ status: 'missing' });
        if (scenario === 'replaced')
          await storage.update('state', {
            slotGeneration: 1,
            homes: original.homes,
          });
        if (scenario === 'changed')
          await storage.update('state', { slotGeneration: 42, homes: {} });
        return true;
      });
      expect(
        await owner.transition(
          home,
          before.revision,
          'delete',
          deleted,
          logout,
        ),
      ).toBe(scenario === 'owned');
      expect(deleted).toHaveBeenCalledTimes(1);
      expect(logout).toHaveBeenCalledTimes(
        scenario === 'changed' || scenario === 'replaced' ? 0 : 1,
      );
      expect(await owner.snapshot(home)).toMatchObject({
        busy: false,
        ptahActivated: false,
      });
    },
  );

  it.each(['success', 'refused', 'changed', 'stale'] as const)(
    'verifies post-save activation under one queue (%s)',
    async (scenario) => {
      const { owner, keys, probe } = setup();
      probe.mockResolvedValue(chat);
      const before = await owner.snapshot(home);
      const login = jest.fn(async () => {
        probe.mockResolvedValue(api);
        return true;
      });
      const save = async () => {
        keys.revision.mockReturnValue(scenario === 'stale' ? 2 : 1);
        if (scenario === 'changed') probe.mockResolvedValue(api);
        return scenario !== 'refused';
      };
      expect(
        await owner.transition(home, before.revision, 'save', save, login),
      ).toBe(scenario === 'success');
      expect(login).toHaveBeenCalledTimes(scenario === 'success' ? 1 : 0);
      expect((await owner.snapshot(home)).ptahActivated).toBe(
        scenario === 'success',
      );
    },
  );

  it.each([
    [chat, 'chatgpt', true],
    [api, 'apiKey', false],
    [{ ...metadata, status: 'signed-out' }, 'signedOut', false],
    [{ ...metadata, status: 'signed-in' }, 'unknown', false],
    [{ ...api, account: { type: 'other' } }, 'unknown', false],
    [{ ...metadata, status: 'timeout' }, 'unknown', false],
    [{ ...metadata, status: 'unavailable', stage: 'home' }, 'unknown', false],
  ] satisfies Array<[CodexAccountProbeResult, string, boolean]>)(
    'uses only a fresh verified account for %j',
    async (result, homeAccount, allowed) => {
      const { owner, probe, keys } = setup();
      probe.mockResolvedValue(result);
      expect(await owner.admit(home, 'openai-codex')).toBe(allowed);
      expect(keys.status).not.toHaveBeenCalled();
      expect(await owner.admit(home, 'codex-api')).toBe(false);
      expect(await owner.snapshot(home)).toMatchObject({
        homeAccount,
        installed: true,
      });
      expect(probe).toHaveBeenCalledTimes(2);
      expect(probe).toHaveBeenCalledWith(home, { refresh: true });
    },
  );

  it('keeps missing executable distinct from a failed account request', async () => {
    const { owner, probe } = setup();
    probe.mockResolvedValue({
      ...metadata,
      status: 'unavailable',
      stage: 'start',
      missingExecutable: true,
    });
    expect(await owner.snapshot(home)).toMatchObject({
      homeAccount: 'unknown',
      installed: false,
      reason: 'missing-executable',
    });
  });

  it('requires successful login and a fresh API read, then clears ownership even on unknown', async () => {
    const { owner, probe, activate } = setup();
    probe.mockResolvedValue(chat);
    expect(await activate()).toBe(false);
    const before = await owner.snapshot(home);
    expect(
      await owner.transition(home, before.revision, 'activate', async () => {
        probe.mockResolvedValue(api);
        return true;
      }),
    ).toBe(true);
    expect((await owner.snapshot(home)).ptahActivated).toBe(true);
    expect(await owner.admit(home, 'codex-api')).toBe(false);
    expect(await owner.admit(home, 'openai-codex')).toBe(false);
    probe.mockResolvedValueOnce({ ...metadata, status: 'timeout' });
    expect((await owner.snapshot(home)).ptahActivated).toBe(false);
    expect((await owner.snapshot(home)).ptahActivated).toBe(false);
  });

  it('keeps the saved activation marker when the spawn gate refuses the probe', async () => {
    const { owner, activate, probe } = setup();
    expect(await activate()).toBe(true);
    expect((await owner.snapshot(home)).ptahActivated).toBe(true);
    // The gate refused the probe: the account is unknown, and nothing was read.
    probe.mockResolvedValueOnce({
      ...metadata,
      status: 'unavailable',
      stage: 'start',
      refusal: new Error('A desktop grant is active.'),
    });
    expect((await owner.snapshot(home)).ptahActivated).toBe(false);
    // The grant ended: the marker is still there.
    expect((await owner.snapshot(home)).ptahActivated).toBe(true);
  });

  it('preserves the admission refusal when a transition replaces the snapshot', async () => {
    const { owner, probe } = setup();
    const before = await owner.snapshot(home);
    const refusal = new Error('DESKTOP_GRANT_ACTIVE');
    let finishProbe!: (result: CodexAccountProbeResult) => void;
    let started!: () => void;
    const probing = new Promise<void>((resolve) => {
      started = resolve;
    });
    probe.mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finishProbe = resolve;
      });
    });
    const admission = owner.admit(home, 'openai-codex');
    await probing;
    const transition = owner.transition(
      home,
      before.revision,
      'chatgpt',
      async () => true,
    );
    const rejected = expect(admission).rejects.toBe(refusal);
    finishProbe({
      ...metadata,
      status: 'unavailable',
      stage: 'start',
      refusal,
    });
    await rejected;
    await transition;
  });

  it('passes a spawn gate refusal on from admit and keeps the later answer', async () => {
    const { owner, probe } = setup();
    const release = bindCodexSpawnGate(() => {
      throw new Error('A desktop grant is active.');
    });
    let refusal: unknown;
    try {
      assertCodexSpawnAllowed();
    } catch (error: unknown) {
      refusal = error;
    } finally {
      release();
    }
    probe.mockResolvedValueOnce({
      ...metadata,
      status: 'unavailable',
      stage: 'start',
      refusal: refusal as Error,
    });
    // The refusal is no answer about the account: it is not "not signed in".
    await expect(owner.admit(home, 'openai-codex')).rejects.toBe(refusal);

    probe.mockResolvedValueOnce({
      ...metadata,
      status: 'unavailable',
      stage: 'start',
      refusal: refusal as Error,
    });
    await expect(owner.isAuthenticated(home)).resolves.toBe(false);

    probe.mockResolvedValue(chat);
    await expect(owner.admit(home, 'openai-codex')).resolves.toBe(true);
  });

  it.each(['chatgpt', 'logout'] as const)(
    'clears the marker after %s even if an API account returns',
    async (action) => {
      const { owner, activate } = setup();
      expect(await activate()).toBe(true);
      const before = await owner.snapshot(home);
      expect(
        await owner.transition(home, before.revision, action, async () => true),
      ).toBe(true);
      expect((await owner.snapshot(home)).ptahActivated).toBe(false);
    },
  );

  it('does not use a confirmation after an external payer change', async () => {
    const { owner, probe } = setup();
    const before = await owner.snapshot(home);
    probe.mockResolvedValue(chat);
    const login = jest.fn(async () => true);
    expect(
      await owner.transition(home, before.revision, 'activate', login),
    ).toBe(false);
    expect(login).not.toHaveBeenCalled();
    expect(await owner.isAuthenticated(home)).toBe(true);
  });

  it('requires a confirmed absent slot for E and revokes it on Stop or Save', async () => {
    const { owner, keys } = setup();
    const confirm = async () =>
      owner.transition(home, (await owner.snapshot(home)).revision, 'confirm');
    expect(await confirm()).toBe(false);
    keys.status.mockResolvedValue({ status: 'unreadable' });
    expect(await confirm()).toBe(false);
    keys.status.mockResolvedValue({ status: 'missing' });
    expect(await confirm()).toBe(true);
    expect((await owner.snapshot(home)).activeAccountConfirmed).toBe(true);
    expect(await owner.admit(home, 'codex-api')).toBe(false);
    expect(
      await owner.transition(
        home,
        (await owner.snapshot(home)).revision,
        'stop',
      ),
    ).toBe(true);
    expect((await owner.snapshot(home)).activeAccountConfirmed).toBe(false);
    expect(await confirm()).toBe(true);
    expect(
      await owner.transition(
        home,
        (await owner.snapshot(home)).revision,
        'save',
        async () => true,
      ),
    ).toBe(true);
    expect((await owner.snapshot(home)).activeAccountConfirmed).toBe(false);
  });

  it.each(['save', 'delete'] as const)(
    'invalidates both homes before %s',
    async (action) => {
      const { owner, activate, storage } = setup();
      expect(await activate()).toBe(true);
      expect(await activate(other)).toBe(true);
      expect((await owner.snapshot(home)).ptahActivated).toBe(true);
      const before = await owner.snapshot(other);
      const write = jest.fn(async () => {
        expect(storage.get()).toEqual({ slotGeneration: 1, homes: {} });
        return true;
      });
      expect(
        await owner.transition(other, before.revision, action, write),
      ).toBe(true);
      expect((await owner.snapshot(home)).ptahActivated).toBe(false);
      expect((await owner.snapshot(other)).ptahActivated).toBe(false);
    },
  );

  it('refuses a second preflighted login without waiting for the first', async () => {
    const { owner, create } = setup();
    const peer = create();
    const first = await owner.snapshot(home);
    const second = await peer.snapshot(home);
    let finish!: (ok: boolean) => void;
    const pending = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const login = owner.transition(
      home,
      first.revision,
      'chatgpt',
      () => pending,
    );
    const restart = jest.fn(async () => true);
    try {
      expect(
        await peer.transition(home, second.revision, 'chatgpt', restart),
      ).toBe(false);
      expect(await peer.snapshot(home)).toMatchObject({
        busy: true,
        revision: first.revision,
      });
      expect(restart).not.toHaveBeenCalled();
    } finally {
      finish(false);
      await login;
    }
    expect((await peer.snapshot(home)).busy).toBe(false);
  });

  it('blocks both routes across windows through terminal cancellation', async () => {
    const { owner, create } = setup();
    const peer = create();
    const before = await owner.snapshot(home);
    let cancel!: (ok: boolean) => void;
    const pending = new Promise<boolean>((done) => {
      cancel = done;
    });
    const login = owner.transition(
      home,
      before.revision,
      'activate',
      () => pending,
    );
    expect((await peer.snapshot(home)).busy).toBe(true);
    expect(await peer.admit(home, 'openai-codex')).toBe(false);
    expect(await peer.admit(home, 'codex-api')).toBe(false);
    cancel(false);
    expect(await login).toBe(false);
    expect((await peer.snapshot(home)).ptahActivated).toBe(false);
  });

  it('rejects a changed home, a stale probe and a changed slot generation', async () => {
    const { owner, probe, keys, notify } = setup();
    const before = await owner.snapshot(home);
    const login = jest.fn(async () => true);
    expect(
      await owner.transition(other, before.revision, 'activate', login),
    ).toBe(false);
    probe.mockImplementationOnce(async () => {
      notify();
      return chat;
    });
    expect(await owner.admit(home, 'openai-codex')).toBe(false);
    const current = await owner.snapshot(home);
    keys.revision.mockReturnValue(1);
    expect(
      await owner.transition(home, current.revision, 'activate', login),
    ).toBe(false);
    expect(login).not.toHaveBeenCalled();
  });

  it.each(['activate', 'logout'] as const)(
    'refuses %s if storage cannot commit',
    async (action) => {
      const { owner, activate, storage } = setup();
      if (action === 'logout') expect(await activate()).toBe(true);
      storage.update.mockRejectedValueOnce(new Error('SENTINEL'));
      const perform = jest.fn(async () => true);
      expect(
        await owner.transition(
          home,
          (await owner.snapshot(home)).revision,
          action,
          perform,
        ),
      ).toBe(false);
      expect(perform).not.toHaveBeenCalled();
      const snapshot = await owner.snapshot(home);
      expect(snapshot).toMatchObject({
        ptahActivated: false,
        activeAccountConfirmed: false,
        reason: 'storage',
      });
      expect(JSON.stringify(snapshot)).not.toContain('SENTINEL');
    },
  );
});
