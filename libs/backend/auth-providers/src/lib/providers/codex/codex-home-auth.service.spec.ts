import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as nodeFs from 'node:fs';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import {
  normalizeCodexHomeKey,
  type CodexHomeAuthReader,
} from '@ptah-extension/codex-runtime';
import {
  CodexHomeAuthService,
  isCodexHomeExplicitlyEmpty,
  resolveCodexHome,
} from './codex-home-auth.service';

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, readFile: jest.fn(actual.readFile) };
});
jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return { ...actual, watch: jest.fn(actual.watch) };
});
const stale = (home: string) => ({
  tokens: { access_token: `old-${home}`, refresh_token: `refresh-${home}` },
  last_refresh: '2000-01-01T00:00:00.000Z',
  preserved: 'metadata',
});

describe('CodexHomeAuthService', () => {
  let root: string;
  let a: string;
  let b: string;
  let service: CodexHomeAuthService;
  let logger: ReturnType<typeof createMockLogger>;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ptah-home-auth-'));
    a = join(root, 'a');
    b = join(root, 'b');
    await Promise.all([mkdir(a), mkdir(b)]);
    logger = createMockLogger();
    service = new CodexHomeAuthService(logger);
  });
  afterEach(async () => {
    const actualFs = jest.requireActual<typeof import('node:fs')>('node:fs');
    jest.mocked(nodeFs.watch).mockImplementation(actualFs.watch);
    await rm(root, { recursive: true, force: true });
  });
  const seed = (home: string, value: unknown) =>
    writeFile(join(home, 'auth.json'), JSON.stringify(value));

  it('resolves trimmed absolute CODEX_HOME or the OS home without HOME precedence', () => {
    expect(resolveCodexHome({ CODEX_HOME: '  relative-home  ' }, () => a)).toBe(
      resolve('relative-home'),
    );
    expect(
      resolveCodexHome({ CODEX_HOME: '  ', HOME: b, USERPROFILE: b }, () => a),
    ).toBe(join(a, '.codex'));
    expect(resolveCodexHome({}, () => a)).toBe(join(a, '.codex'));
  });

  it('detects only explicitly empty Codex home settings', () => {
    expect(isCodexHomeExplicitlyEmpty({ CODEX_HOME: '' })).toBe(true);
    expect(isCodexHomeExplicitlyEmpty({ HOME: '' })).toBe(true);
    expect(isCodexHomeExplicitlyEmpty({ HOME: '', USERPROFILE: a })).toBe(
      false,
    );
    expect(isCodexHomeExplicitlyEmpty({ CODEX_HOME: ' ', HOME: '' })).toBe(
      false,
    );
    expect(isCodexHomeExplicitlyEmpty({})).toBe(false);
  });

  it.each([
    ['absent', undefined, 'signed-out', { authenticated: false, stale: false }],
    ['invalid JSON', '{', 'unreadable', { authenticated: false, stale: false }],
    ['stale token', stale('a'), 'stale', { authenticated: true, stale: true }],
    [
      'fresh token',
      {
        tokens: { access_token: 'synthetic-access' },
        last_refresh: new Date().toISOString(),
      },
      'signed-in',
      { authenticated: true, stale: false },
    ],
    [
      'API key',
      { OPENAI_API_KEY: 'synthetic-key' },
      'signed-in',
      { authenticated: true, stale: false },
    ],
  ] as const)(
    'classifies %s from one disk read without changing token status',
    async (_name, fixture, outcome, tokenStatus) => {
      if (fixture !== undefined) {
        await writeFile(
          join(a, 'auth.json'),
          typeof fixture === 'string' ? fixture : JSON.stringify(fixture),
        );
      }
      const auth = service.forHome(a);
      expect(await auth.getTokenStatus()).toEqual(tokenStatus);
      const read = jest.mocked(fs.readFile);
      read.mockClear();
      expect(await auth.getSignInOutcome()).toBe(outcome);
      expect(read).toHaveBeenCalledTimes(1);
      expect(await auth.getTokenStatus()).toEqual(tokenStatus);
    },
  );

  it('reports an inaccessible auth file as unreadable without logging the path', async () => {
    const failure = Object.assign(new Error('synthetic-private-path'), {
      code: 'EACCES',
    });
    jest.mocked(fs.readFile).mockRejectedValueOnce(failure);
    expect(await service.forHome(a).getSignInOutcome()).toBe('unreadable');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      'synthetic-private-path',
    );
  });

  it.each([
    ['ENOENT', 'signed-out'],
    ['ENOTDIR', 'signed-out'],
    ['EACCES', 'unreadable'],
  ] as const)(
    'reads %s from a cross-realm shaped error',
    async (code, expected) => {
      jest
        .mocked(fs.readFile)
        .mockRejectedValueOnce({ code, message: 'synthetic-private-path' });
      expect(await service.forHome(a).getSignInOutcome()).toBe(expected);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
        'synthetic-private-path',
      );
    },
  );

  it('treats a missing parent directory as signed out', async () => {
    expect(
      await service.forHome(join(root, 'missing')).getSignInOutcome(),
    ).toBe('signed-out');
    const file = join(root, 'not-a-directory');
    await writeFile(file, 'synthetic');
    expect(await service.forHome(file).getSignInOutcome()).toBe('signed-out');
  });

  it('shares the core home key across trailing separators and Windows case aliases', () => {
    const alias =
      process.platform === 'win32' ? `${a.toUpperCase()}/` : `${a}/`;
    expect(service.forHome(alias)).toBe(service.forHome(a));
    expect(resolveCodexHome({ CODEX_HOME: alias })).toBe(resolve(alias));
  });

  (process.platform === 'win32' ? it : it.skip)(
    'preserves mixed-case filesystem paths while Windows case aliases share an owner',
    async () => {
      const home = join(root, 'MixedCaseHome');
      await mkdir(home);
      await seed(home, stale('mixed'));
      const read = jest.mocked(fs.readFile);
      const watcher = jest.mocked(nodeFs.watch);
      const owner = service.forHome(home);
      const subscription = service.watch(home.toLowerCase(), jest.fn());
      try {
        expect(resolveCodexHome({ CODEX_HOME: home })).toBe(home);
        expect(service.forHome(home.toUpperCase())).toBe(owner);
        expect(await service.isAuthenticated(home.toUpperCase())).toBe(true);
        expect(read).toHaveBeenCalledWith(join(home, 'auth.json'), 'utf-8');
        expect(watcher).toHaveBeenCalledWith(home, expect.any(Function));
      } finally {
        subscription.dispose();
      }
    },
  );

  it('implements the credential-free port and isolates invalid auth and cache by home', async () => {
    const reader: CodexHomeAuthReader = service;
    await seed(a, { OPENAI_API_KEY: 'synthetic-key' });
    await seed(b, { tokens: { access_token: 42 } });
    expect(await reader.isAuthenticated(a)).toBe(true);
    expect(await reader.isAuthenticated(b)).toBe(false);
    expect(await reader.isAuthenticated(join(root, 'missing'))).toBe(false);
  });

  it('checks usage eligibility without reading auth.json', async () => {
    await seed(a, { OPENAI_API_KEY: 'synthetic-key' });
    await seed(b, { tokens: { access_token: 42 } });
    const read = jest.mocked(fs.readFile);
    read.mockClear();
    for (const home of [a, b, join(root, 'missing')]) {
      await expect(service.getUsageEligibility(home)).resolves.toBe(
        'supported',
      );
    }
    expect(read.mock.calls.map(([path]) => path)).toEqual(
      [a, b, join(root, 'missing')].map((home) => join(home, 'config.toml')),
    );
  });

  it.each([
    ['model_provider = "custom"', 'unsupported-config'],
    [String.raw`model_provider = "open\u0061i"`, 'supported'],
    [String.raw`model_provider = "cust\U0000006Fm"`, 'unsupported-config'],
    [String.raw`model_provider = 'open\u0061i'`, 'unsupported-config'],
    [
      "openai_base_url = 'https://proxy.example/v1' # custom",
      'unsupported-config',
    ],
    ['chatgpt_base_url = "https://proxy.example"', 'unsupported-config'],
    [
      'model_provider = "openai"\nopenai_base_url = "https://api.openai.com/v1/"',
      'supported',
    ],
    ['[model_providers.custom]\nmodel_provider = "custom"', 'supported'],
  ] as const)(
    'checks usage eligibility from config.toml (%s)',
    async (config, expected) => {
      await writeFile(join(a, 'config.toml'), config);
      await expect(service.getUsageEligibility(a)).resolves.toBe(expected);
    },
  );

  it.each([
    {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: 'synthetic-id',
        access_token: 'synthetic-access',
        refresh_token: 'synthetic-refresh',
        account_id: 'synthetic-account',
      },
      last_refresh: new Date().toISOString(),
      future_field: true,
    },
    {
      auth_mode: 'apikey',
      OPENAI_API_KEY: 'synthetic-key',
      tokens: null,
      last_refresh: null,
    },
    {
      auth_mode: null,
      OPENAI_API_KEY: null,
      tokens: {
        access_token: 'synthetic-access',
        id_token: null,
        refresh_token: null,
        account_id: null,
      },
      last_refresh: null,
      api_base_url: null,
    },
  ])(
    'accepts real external auth.json shapes with synthetic credentials: %j',
    async (auth) => {
      await seed(a, auth);
      expect(await service.isAuthenticated(a)).toBe(true);
    },
  );

  it('accepts fully null optional fields as unauthenticated', async () => {
    await seed(a, {
      auth_mode: null,
      OPENAI_API_KEY: null,
      openai_api_key: null,
      tokens: null,
      last_refresh: null,
      api_base_url: null,
    });
    expect(await service.isAuthenticated(a)).toBe(false);
  });

  it('shares a host owner but routes diagnostics to every registered logger exactly once', async () => {
    const workspace = createMockWorkspaceProvider();
    const otherLogger = createMockLogger();
    const first = CodexHomeAuthService.forHost(logger, workspace);
    first.forHome(a);
    const second = CodexHomeAuthService.forHost(otherLogger, workspace);
    CodexHomeAuthService.forHost(otherLogger, workspace);
    expect(first).toBe(second);
    await writeFile(join(a, 'auth.json'), '{');
    expect(await second.isAuthenticated(a)).toBe(false);
    expect(otherLogger.warn.mock.calls).toEqual(logger.warn.mock.calls);
    expect(otherLogger.warn).toHaveBeenCalledTimes(1);
  });

  it('reference-counts watcher subscriptions and emits only credential-free scoped events', async () => {
    await seed(a, stale('a'));
    const callbacks = new Map<string, (event: string, name: string) => void>();
    jest.mocked(nodeFs.watch).mockImplementation(((
      dir: string,
      listener: (event: string, name: string) => void,
    ) => {
      callbacks.set(dir, listener);
      return { on: jest.fn(), close: jest.fn() } as unknown as nodeFs.FSWatcher;
    }) as unknown as typeof nodeFs.watch);
    const first = jest.fn();
    const second = jest.fn();
    const other = jest.fn();
    const x = service.watch(a, first);
    const y = service.watch(a, second);
    const z = service.watch(b, other);
    try {
      x.dispose();
      x.dispose();
      callbacks.get(a)?.('change', 'auth.json');
      await new Promise((done) => setTimeout(done, 300));
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledWith({
        home: normalizeCodexHomeKey(a, process.platform),
        generation: 1,
        kind: 'changed',
      });
      expect(other).not.toHaveBeenCalled();
    } finally {
      x.dispose();
      y.dispose();
      z.dispose();
    }
  });
});
