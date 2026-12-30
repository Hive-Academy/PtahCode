import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { container } from 'tsyringe';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  TOKENS,
  type IAuthSecretsService,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  parseQuotaOwnerRef,
  resetSharedAmbientEnvSeedForTests,
  type SessionQuotaProbe,
  type SessionQuotaRoute,
} from '@ptah-extension/agent-sdk';
import type { QuotaOwnerRef } from '@ptah-extension/shared';
import { ClaudeAmbientLoginStatusReader } from '../accounts/claude-ambient-login-status';
import { CodexHomeResolver } from '../providers/codex/codex-home-resolver';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import { CODEX_PROXY_TOKEN_PLACEHOLDER } from '../providers/codex/codex-provider.types';
import { OLLAMA_AUTH_TOKEN_PLACEHOLDER } from '../providers/local/local-provider.types';
import {
  ProviderOwnerResolver,
  accountOwnerKey,
  cliStoreOwnerKey,
  credentialFromHeaders,
  credentialOwnerKey,
  normaliseOwnerProviderId,
  ownerFingerprint,
  quotaOwnerRefFromKey,
  unknownOwnerKey,
  type ClaudeAccountInfo,
} from './provider-owner.resolver';
import { PlanCredentialSource } from './plan-credential.source';
import { resetOpenCodeGoCredentialCacheForTests } from './opencode-go-credential';

jest.mock('node:fs', () => ({ readFileSync: jest.fn(), statSync: jest.fn() }));

const SECRET = 'sk-private-credential-123';
const EMAIL = 'private-user@example.test';

function harness(
  options: {
    keys?: Record<string, string | undefined>;
    keyReadFails?: boolean;
    apiKeyCredential?: string | undefined;
    route?: SessionQuotaRoute | null;
    account?: ClaudeAccountInfo;
    codexOwnerKey?: string | null;
    codexOwnerKeyAfterRead?: string | null;
    explicitHome?: string;
    explicitOwnerKey?: string | null;
    fileContent?: string;
    fileReadFails?: boolean;
  } = {},
) {
  const logger = createMockLogger();
  const getProviderKey = jest.fn(async (slot: string) => {
    if (options.keyReadFails) throw new Error(`store failure for ${SECRET}`);
    return options.keys?.[slot];
  });
  const getCredential = jest.fn(async () => {
    if (options.keyReadFails) throw new Error(`store failure for ${SECRET}`);
    return options.apiKeyCredential;
  });
  const probe = {
    readAccount: jest.fn(async () => options.account ?? null),
    readPlanUsage: jest.fn(async () => null),
    readAccountForRoute: jest.fn(),
    readPlanUsageForRoute: jest.fn(),
    sessionRoute: jest.fn(() =>
      options.route === undefined ? null : options.route,
    ),
  } satisfies SessionQuotaProbe;
  const codexHome = new CodexHomeResolver(resolve('synthetic-codex-home'));
  const readFile = readFileSync as jest.MockedFunction<typeof readFileSync>;
  const stat = statSync as jest.MockedFunction<typeof statSync>;
  stat.mockReturnValue({ mtimeMs: 1, size: 1 } as ReturnType<typeof statSync>);
  readFile.mockImplementation(() => {
    if (options.fileReadFails) throw new Error('account file unavailable');
    return options.fileContent ?? '';
  });
  let codexUsageRead = false;
  const codexAccountUsage = {
    currentOwnerKey: (home?: string) =>
      home !== undefined && home !== codexHome.path
        ? home === options.explicitHome && codexUsageRead
          ? (options.explicitOwnerKey ?? null)
          : null
        : codexUsageRead
          ? (options.codexOwnerKeyAfterRead ?? options.codexOwnerKey ?? null)
          : (options.codexOwnerKey ?? null),
    getAccountUsage: jest.fn(async () => {
      codexUsageRead = true;
      return { status: 'available' as const, providerId: 'openai-codex' };
    }),
    clearCache: jest.fn(),
    close: jest.fn(async () => undefined),
  };
  const resolver = new ProviderOwnerResolver(
    logger as unknown as Logger,
    { getProviderKey, getCredential } as unknown as IAuthSecretsService,
    probe,
    codexAccountUsage,
    codexHome,
    { accountIdentity: async () => null } as never,
  );
  return {
    resolver,
    logger,
    getProviderKey,
    getCredential,
    probe,
    codexHome,
    readFile,
    codexAccountUsage,
  };
}

function expectRestorable(ref: QuotaOwnerRef): void {
  expect(parseQuotaOwnerRef(ref)).toEqual(ref);
  expect(ref.key).toMatch(
    /^[a-z0-9][a-z0-9._-]{0,63}#(account|credential|cli-store|unknown):[0-9a-f]{16}$/,
  );
  expect(ref.label).not.toContain('@');
}

describe('ownerFingerprint', () => {
  it('is the first 16 lowercase hex characters of the domain-tagged SHA-256', () => {
    const expected = createHash('sha256')
      .update(`ptah-quota-owner\0${SECRET}`)
      .digest('hex')
      .slice(0, 16);
    expect(ownerFingerprint(SECRET)).toBe(expected);
    expect(ownerFingerprint(SECRET)).toMatch(/^[0-9a-f]{16}$/);
    expect(ownerFingerprint('a')).not.toBe(ownerFingerprint('b'));
  });
});

describe('credentialFromHeaders (F78)', () => {
  it.each([CODEX_PROXY_TOKEN_PLACEHOLDER, OLLAMA_AUTH_TOKEN_PLACEHOLDER])(
    'rejects placeholder credentials from both supported headers',
    (placeholder) => {
      expect(
        credentialFromHeaders({ authorization: `Bearer ${placeholder}` }),
      ).toBeNull();
      expect(credentialFromHeaders({ 'x-api-key': placeholder })).toBeNull();
    },
  );
  it.each([
    ['lower-case bearer', { authorization: 'bearer K' }, 'K'],
    ['Bearer with two spaces', { Authorization: 'Bearer  K' }, 'K'],
    ['Basic scheme', { Authorization: 'Basic X' }, 'X'],
    ['raw authorization', { Authorization: 'K' }, 'K'],
    [
      'one scheme stripped only',
      { Authorization: 'Bearer Bearer K' },
      'Bearer K',
    ],
    [
      'x-api-key over authorization',
      { 'x-api-key': 'A', authorization: 'Bearer B' },
      'A',
    ],
    ['mixed-case X-Api-Key', { 'X-Api-Key': ' K ' }, 'K'],
    [
      'repeated header uses its first value',
      { authorization: ['Bearer K', 'Bearer Z'] },
      'K',
    ],
    [
      'scheme glued to the value is not a scheme',
      { authorization: 'BearerK' },
      'BearerK',
    ],
    [
      'empty x-api-key falls back to authorization',
      { 'x-api-key': '  ', authorization: 'Bearer K' },
      'K',
    ],
  ])('%s', (_name, headers, expected) => {
    expect(credentialFromHeaders(headers)).toBe(expected);
  });

  it.each([
    ['no headers', {}],
    ['empty authorization', { authorization: '' }],
    ['scheme only', { authorization: 'Bearer   ' }],
    ['undefined values', { authorization: undefined, 'x-api-key': undefined }],
  ])('%s gives null', (_name, headers) => {
    expect(credentialFromHeaders(headers)).toBeNull();
  });
});

describe('owner keys', () => {
  it('builds every kind as <providerId>#<kind>:<16 hex> and each ref restores (all four kinds)', () => {
    const refs = [
      quotaOwnerRefFromKey(accountOwnerKey('anthropic', `${EMAIL}\0org`)),
      quotaOwnerRefFromKey(credentialOwnerKey('ollama-cloud', SECRET)),
      quotaOwnerRefFromKey(cliStoreOwnerKey('opencode', resolve('store'))),
      quotaOwnerRefFromKey(unknownOwnerKey('openai-codex', resolve('home'))),
    ];
    expect(refs.map((ref) => ref.identityKind)).toEqual([
      'account',
      'credential',
      'cli-store',
      'unknown',
    ]);
    expect(refs.map((ref) => ref.label)).toEqual([
      'Claude account',
      'Ollama Cloud API key',
      'OpenCode CLI login',
      'Codex (owner unknown)',
    ]);
    for (const ref of refs) expectRestorable(ref);
  });

  it('trims the credential before hashing', () => {
    expect(credentialOwnerKey('p', `  ${SECRET} `)).toBe(
      credentialOwnerKey('p', SECRET),
    );
  });

  it('normalises provider ids into the restorable slug', () => {
    expect(normaliseOwnerProviderId('OpenAI-Codex')).toBe('openai-codex');
    expect(normaliseOwnerProviderId(' my provider/1 ')).toBe('my-provider-1');
    expect(normaliseOwnerProviderId('--x')).toBe('x');
    expect(normaliseOwnerProviderId('###')).toBe('unknown');
    expect(normaliseOwnerProviderId('a'.repeat(80))).toHaveLength(64);
    const ref = quotaOwnerRefFromKey(
      credentialOwnerKey('Custom Provider!', SECRET),
    );
    expect(ref.providerId).toBe('custom-provider-');
    expect(ref.label).toBe('Provider API key');
    expectRestorable(ref);
  });

  it('keys a CLI store path case-insensitively on Windows only', () => {
    const lower = cliStoreOwnerKey('opencode', 'C:\\Users\\Dev\\Store');
    const upper = cliStoreOwnerKey('opencode', 'c:\\users\\dev\\store');
    if (process.platform === 'win32') expect(lower).toBe(upper);
    else expect(lower).not.toBe(upper);
  });

  it('rejects a key that is not canonical', () => {
    expect(() => quotaOwnerRefFromKey('anthropic:abc')).toThrow(
      'Not a canonical quota owner key',
    );
  });
});

describe('ProviderOwnerResolver', () => {
  it('F67b: a proxy request key equals the stored-key owner (Bearer K and mixed-case X-Api-Key)', async () => {
    const { resolver } = harness({ keys: { 'ollama-cloud': SECRET } });
    const stored = await resolver.ownerForProviderKey('ollama-cloud');
    const bearer = credentialFromHeaders({ Authorization: `Bearer ${SECRET}` });
    const apiKey = credentialFromHeaders({ 'X-Api-Key': SECRET });
    expect(bearer).not.toBeNull();
    expect(apiKey).not.toBeNull();
    expect(credentialOwnerKey('ollama-cloud', bearer as string)).toBe(
      stored.key,
    );
    expect(credentialOwnerKey('ollama-cloud', apiKey as string)).toBe(
      stored.key,
    );
    expect(stored.identityKind).toBe('credential');
    expectRestorable(stored);
  });

  describe('direct Anthropic API key (issue #1727)', () => {
    const envApiKey = process.env['ANTHROPIC_API_KEY'];
    afterEach(() => {
      if (envApiKey === undefined) delete process.env['ANTHROPIC_API_KEY'];
      else process.env['ANTHROPIC_API_KEY'] = envApiKey;
      resetSharedAmbientEnvSeedForTests();
    });

    it.each(['anthropic', 'claude-cli'])(
      'uses the direct API credential for the %s key owner',
      async (providerId) => {
        delete process.env['ANTHROPIC_API_KEY'];
        resetSharedAmbientEnvSeedForTests();
        const { resolver, getProviderKey, getCredential } = harness({
          apiKeyCredential: SECRET,
        });
        const stored = await resolver.ownerForProviderKey(providerId);
        expect(getCredential).toHaveBeenCalledWith('apiKey');
        expect(getProviderKey).not.toHaveBeenCalledWith(providerId);
        expect(stored.identityKind).toBe('credential');
        expect(stored.key).toBe(credentialOwnerKey('anthropic', SECRET));
        expectRestorable(stored);
      },
    );

    it('gives a different stored key a different owner', async () => {
      delete process.env['ANTHROPIC_API_KEY'];
      resetSharedAmbientEnvSeedForTests();
      const first = await harness({
        apiKeyCredential: SECRET,
      }).resolver.ownerForProviderKey('anthropic');
      const second = await harness({
        apiKeyCredential: 'sk-ant-a-different-key',
      }).resolver.ownerForProviderKey('anthropic');
      expect(first.key).not.toBe(second.key);
    });

    it('is unknown, never a provider-key-slot placeholder, when no key is configured anywhere', async () => {
      delete process.env['ANTHROPIC_API_KEY'];
      resetSharedAmbientEnvSeedForTests();
      const { resolver } = harness({ apiKeyCredential: undefined });
      const ref = await resolver.ownerForProviderKey('anthropic');
      expect(ref.identityKind).toBe('unknown');
      expect(ref.key).toBe(
        unknownOwnerKey('anthropic', 'provider-key:anthropic'),
      );
    });

    it('falls back to a bare ANTHROPIC_API_KEY when no credential is stored', async () => {
      process.env['ANTHROPIC_API_KEY'] = SECRET;
      resetSharedAmbientEnvSeedForTests();
      const { resolver, getCredential } = harness({
        apiKeyCredential: undefined,
      });
      const ref = await resolver.ownerForProviderKey('anthropic');
      expect(getCredential).toHaveBeenCalledWith('apiKey');
      expect(ref.identityKind).toBe('credential');
      expect(ref.key).toBe(credentialOwnerKey('anthropic', SECRET));
    });

    it('prefers the stored credential over the environment variable', async () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-env-key';
      resetSharedAmbientEnvSeedForTests();
      const { resolver } = harness({ apiKeyCredential: SECRET });
      const ref = await resolver.ownerForProviderKey('anthropic');
      expect(ref.key).toBe(credentialOwnerKey('anthropic', SECRET));
    });

    it('never logs or returns the raw key', async () => {
      delete process.env['ANTHROPIC_API_KEY'];
      resetSharedAmbientEnvSeedForTests();
      const { resolver, logger } = harness({ apiKeyCredential: SECRET });
      const ref = await resolver.ownerForProviderKey('anthropic');
      const loggedCalls = [
        ...(logger.warn as jest.Mock).mock.calls,
        ...(logger.info as jest.Mock).mock.calls,
        ...(logger.debug as jest.Mock).mock.calls,
        ...(logger.error as jest.Mock).mock.calls,
      ];
      const serialized = JSON.stringify({ ref, loggedCalls });
      expect(serialized).not.toContain(SECRET);
    });
  });

  describe('ownerForCredential (issue #1727)', () => {
    it('hashes the credential already in hand, without reading the secret store', async () => {
      const { resolver, getProviderKey, getCredential } = harness();
      const ref = resolver.ownerForCredential('anthropic', SECRET);
      expect(getProviderKey).not.toHaveBeenCalled();
      expect(getCredential).not.toHaveBeenCalled();
      expect(ref.identityKind).toBe('credential');
      expect(ref.key).toBe(credentialOwnerKey('anthropic', SECRET));
      expectRestorable(ref);
    });

    it('gives a different credential a different owner', () => {
      const { resolver } = harness();
      const first = resolver.ownerForCredential('anthropic', SECRET);
      const second = resolver.ownerForCredential(
        'anthropic',
        'sk-ant-a-different-key',
      );
      expect(first.key).not.toBe(second.key);
    });

    it('is unknown for a missing or placeholder credential', () => {
      const { resolver } = harness();
      const ref = resolver.ownerForCredential('anthropic', '   ');
      expect(ref.identityKind).toBe('unknown');
    });
  });

  it.each([
    ['missing', undefined],
    ['blank', '   '],
    ['an Ollama placeholder', OLLAMA_AUTH_TOKEN_PLACEHOLDER],
    ['a proxy placeholder', CODEX_PROXY_TOKEN_PLACEHOLDER],
  ])(
    'gives an unknown owner when the stored key is %s',
    async (_name, stored) => {
      const { resolver } = harness({ keys: { 'ollama-cloud': stored } });
      const ref = await resolver.ownerForProviderKey('ollama-cloud');
      expect(ref.identityKind).toBe('unknown');
      expect(ref.key).toBe(
        unknownOwnerKey('ollama-cloud', 'provider-key:ollama-cloud'),
      );
      expectRestorable(ref);
    },
  );

  it('a failed secret read gives unknown and logs neither the error nor the secret', async () => {
    const { resolver, logger } = harness({ keyReadFails: true });
    const ref = await resolver.ownerForProviderKey('ollama-cloud');
    expect(ref.identityKind).toBe('unknown');
    expect(logger.warn).toHaveBeenCalledWith(
      '[ProviderOwnerResolver] provider key read failed',
      { providerId: 'ollama-cloud' },
    );
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain(
      SECRET,
    );
  });

  it("reads a Ptah CLI agent's own slot and keys it under the lane's provider", async () => {
    const { resolver, getProviderKey } = harness({
      keys: { 'ptahCli.glm-1': SECRET },
    });
    const ref = await resolver.ownerForPtahCli('glm-1', 'z-ai');
    expect(getProviderKey).toHaveBeenCalledWith('ptahCli.glm-1');
    expect(ref.key).toBe(credentialOwnerKey('z-ai', SECRET));
    const missing = await harness().resolver.ownerForPtahCli('glm-1', 'z-ai');
    expect(missing.key).toBe(unknownOwnerKey('z-ai', 'ptah-cli:glm-1'));
  });

  it('bills an Ollama Cloud Ptah CLI agent to the shared ollama-cloud provider key, not its sign-in placeholder slot', async () => {
    const { resolver, getProviderKey } = harness({
      keys: {
        'ptahCli.glm-1': OLLAMA_AUTH_TOKEN_PLACEHOLDER,
        'ollama-cloud': SECRET,
      },
    });
    const ref = await resolver.ownerForPtahCli('glm-1', 'ollama-cloud');
    // The agent's own placeholder slot is not what identifies the account.
    expect(getProviderKey).toHaveBeenCalledWith('ptahCli.glm-1');
    expect(getProviderKey).toHaveBeenCalledWith('ollama-cloud');
    expect(ref.key).toBe(credentialOwnerKey('ollama-cloud', SECRET));
    expect(ref.identityKind).toBe('credential');
    const empty = await harness({
      keys: { 'ollama-cloud': SECRET },
    }).resolver.ownerForPtahCli('glm-1', 'ollama-cloud');
    expect(empty.key).toBe(credentialOwnerKey('ollama-cloud', SECRET));
  });

  it('bills an Ollama Cloud Ptah CLI agent with its own real key to that key', async () => {
    const own = 'agent-own-ollama-key';
    const { resolver, getProviderKey } = harness({
      keys: { 'ptahCli.glm-1': own, 'ollama-cloud': SECRET },
    });
    const ref = await resolver.ownerForPtahCli('glm-1', 'ollama-cloud');
    expect(ref.key).toBe(credentialOwnerKey('ollama-cloud', own));
    expect(getProviderKey).not.toHaveBeenCalledWith('ollama-cloud');
  });

  it('keys a Claude account by email plus organization, and unknown without an email', () => {
    const { resolver } = harness();
    const a = resolver.ownerForClaudeAccount(
      { email: EMAIL, organization: 'Org A' },
      'session:s1',
    );
    const b = resolver.ownerForClaudeAccount(
      { email: EMAIL, organization: 'Org B' },
      'session:s1',
    );
    expect(a).toEqual({
      providerId: 'anthropic',
      identityKind: 'account',
      label: 'Claude account',
      key: accountOwnerKey('anthropic', `${EMAIL}\0Org A`),
    });
    expect(b.key).not.toBe(a.key);
    const unknown = resolver.ownerForClaudeAccount(
      { apiKeySource: 'user' },
      'session:s1',
    );
    expect(unknown.key).toBe(unknownOwnerKey('anthropic', 'session:s1'));
    expect(unknown.label).toBe('Claude identity unavailable (no email)');
    expect(
      resolver.ownerForClaudeAccount(null, 'session:s2').identityKind,
    ).toBe('unknown');
    for (const ref of [a, b, unknown]) expectRestorable(ref);
  });

  it('uses the Codex owner key when one was read, else an unknown owner keyed by CODEX_HOME', () => {
    const known = accountOwnerKey(
      'openai-codex',
      `${resolve('synthetic-codex-home')}\0${EMAIL}`,
    );
    expect(
      harness({ codexOwnerKey: known }).resolver.ownerForCodexHome(),
    ).toEqual({
      providerId: 'openai-codex',
      identityKind: 'account',
      label: 'Codex account',
      key: known,
    });
    const { resolver, codexHome } = harness();
    const unknown = resolver.ownerForCodexHome();
    expect(unknown.key).toBe(unknownOwnerKey('openai-codex', codexHome.path));
    expect(unknown.label).toBe('Codex identity unavailable');
    expectRestorable(unknown);
  });

  it('uses the same home material for Codex snapshots and the legacy API ledger', () => {
    const { resolver, codexHome } = harness();
    const other = resolve('other-codex-home');
    for (const home of [
      undefined,
      codexHome.path,
      codexHome.path + '/.',
      other,
    ]) {
      const material = home === other ? other : codexHome.path;
      const api = resolver.ownerForCodexApiHome(home);
      expectRestorable(api);
      expect(api.key).toBe(unknownOwnerKey('codex-api', material));
      const spend = resolver.codexApiSpendOwnerKey(home);
      expect(spend).toBe(unknownOwnerKey('openai-codex', material));
      expect(spend).toBe(resolver.ownerForCodexHome(home).key);
      expect(spend).not.toBe(api.key);
    }
    expect(resolver.codexApiSpendOwnerKey(other)).not.toBe(
      resolver.codexApiSpendOwnerKey(),
    );
    expect(resolver.ownerForCodexApiHome(other)).not.toEqual(
      resolver.ownerForCodexApiHome(),
    );
  });

  it('keeps API spend independent of cached ChatGPT identity and key replacement', async () => {
    const known = accountOwnerKey('openai-codex', EMAIL);
    const h = harness({
      codexOwnerKey: known,
      keys: { codex: 'sentinel-codex-first' },
      route: {
        providerId: 'codex-api',
        routeKind: 'proxy',
      } as SessionQuotaRoute,
    });
    const current = jest.spyOn(h.codexAccountUsage, 'currentOwnerKey');
    const api = h.resolver.ownerForCodexApiHome();
    const spend = h.resolver.codexApiSpendOwnerKey();
    expect(spend).toBe(unknownOwnerKey('openai-codex', h.codexHome.path));
    expect(spend).not.toBe(known);
    expect(api.providerId).toBe('codex-api');
    await expect(h.resolver.ownerForProviderKey('codex-api')).resolves.toEqual(
      api,
    );
    await expect(h.resolver.ownerForSession('session-1')).resolves.toEqual(api);
    for (const key of ['sentinel-codex-first', 'sentinel-codex-second']) {
      expect(h.resolver.ownerForCredential('codex-api', key)).toEqual(api);
      expect(h.resolver.codexApiSpendOwnerKey()).toBe(spend);
    }
    expect(current).not.toHaveBeenCalled();
    expect(h.codexAccountUsage.getAccountUsage).not.toHaveBeenCalled();
    expect(h.resolver.ownerForCodexHome().key).toBe(known);
    await expect(
      h.resolver.ownerForProviderKey('openai-codex'),
    ).resolves.toMatchObject({ key: known });
    expect(h.getProviderKey).not.toHaveBeenCalled();
    expect(JSON.stringify({ api, spend, logger: h.logger })).not.toContain(
      'sentinel-codex',
    );
  });

  it('reads Codex account usage before resolving its discovery owner', async () => {
    const known = accountOwnerKey(
      'openai-codex',
      `${resolve('synthetic-codex-home')}\0${EMAIL}`,
    );
    const h = harness({ codexOwnerKeyAfterRead: known });

    await expect(h.resolver.resolveCodexHomeOwner()).resolves.toMatchObject({
      key: known,
    });
    expect(h.codexAccountUsage.getAccountUsage).toHaveBeenCalledTimes(1);
    expect(h.codexAccountUsage.getAccountUsage).toHaveBeenCalledWith();
  });

  it('keys CLI stores by their on-disk root', () => {
    const previous = process.env['XDG_DATA_HOME'];
    const previousGrokHome = process.env['GROK_HOME'];
    const previousHome = process.env['HOME'];
    process.env['XDG_DATA_HOME'] = resolve('xdg-data');
    process.env['GROK_HOME'] = resolve('grok-home');
    process.env['HOME'] = resolve('isolated-home');
    try {
      const { resolver } = harness();
      const opencode = resolver.ownerForCliStore('opencode');
      expect(opencode.key).toBe(
        cliStoreOwnerKey('opencode', join(resolve('xdg-data'), 'opencode')),
      );
      expect(opencode.label).toBe('OpenCode CLI login');
      const antigravity = resolver.ownerForCliStore('antigravity');
      expect(antigravity.identityKind).toBe('cli-store');
      expect(antigravity.label).toBe('Antigravity CLI login');
      // The Antigravity profile follows the effective home, so an isolated
      // profile cannot be attributed the developer's CLI store (issue #1795).
      expect(antigravity.key).toBe(
        cliStoreOwnerKey(
          'antigravity',
          join(resolve('isolated-home'), '.gemini'),
        ),
      );
      const grok = resolver.ownerForCliStore('grok');
      expect(grok.key).toBe(cliStoreOwnerKey('grok', resolve('grok-home')));
      expect(grok.identityKind).toBe('cli-store');
      expect(grok.label).toBe('Grok CLI login');
      const kimi = resolver.ownerForCliStore('kimi');
      expect(kimi.key).toBe(
        cliStoreOwnerKey(
          'kimi',
          join(require('node:os').homedir(), '.kimi-code'),
        ),
      );
      expect(kimi.identityKind).toBe('cli-store');
      for (const ref of [opencode, antigravity, grok, kimi])
        expectRestorable(ref);
    } finally {
      if (previous === undefined) delete process.env['XDG_DATA_HOME'];
      else process.env['XDG_DATA_HOME'] = previous;
      if (previousGrokHome === undefined) delete process.env['GROK_HOME'];
      else process.env['GROK_HOME'] = previousGrokHome;
      if (previousHome === undefined) delete process.env['HOME'];
      else process.env['HOME'] = previousHome;
    }
  });

  describe('ownerForOpenCode', () => {
    const ENV_NAMES = [
      'XDG_DATA_HOME',
      'OPENCODE_AUTH_CONTENT',
      'OPENCODE_API_KEY',
    ] as const;
    const GO_AUTH = JSON.stringify({
      'opencode-go': { type: 'api', key: 'go-key' },
    });
    let saved: Record<string, string | undefined>;
    const dataDir = () => join(resolve('xdg-data'), 'opencode');

    beforeEach(() => {
      saved = Object.fromEntries(
        ENV_NAMES.map((name) => [name, process.env[name]]),
      );
      for (const name of ENV_NAMES) delete process.env[name];
      process.env['XDG_DATA_HOME'] = resolve('xdg-data');
      resetOpenCodeGoCredentialCacheForTests();
    });
    afterEach(() => {
      for (const name of ENV_NAMES) {
        const value = saved[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    // Ptah no longer reads OpenCode's own credential store, so a Go key there
    // cannot select the Go owner; lanes bill the OpenCode CLI store instead.
    it('bills the OpenCode store even when the CLI store holds a Go key', () => {
      process.env['OPENCODE_AUTH_CONTENT'] = GO_AUTH;
      const { resolver } = harness();
      const store = cliStoreOwnerKey('opencode', dataDir());
      const owner = resolver.ownerForOpenCode();
      expect(owner.key).toBe(store);
      expectRestorable(owner);
      expect(JSON.stringify(owner)).not.toContain('go-key');
      expect(resolver.ownerForOpenCode('opencode-go/kimi-k2').key).toBe(store);
    });

    it('bills the OpenCode store for a Zen or third-party model even with a Go key', () => {
      process.env['OPENCODE_AUTH_CONTENT'] = GO_AUTH;
      const { resolver } = harness();
      const store = cliStoreOwnerKey('opencode', dataDir());
      expect(resolver.ownerForOpenCode('opencode/grok-code').key).toBe(store);
      expect(resolver.ownerForOpenCode('anthropic/claude-sonnet').key).toBe(
        store,
      );
    });

    it('bills the OpenCode store when there is no Go key', () => {
      const { resolver } = harness({ fileContent: '{}' });
      const store = cliStoreOwnerKey('opencode', dataDir());
      expect(resolver.ownerForOpenCode().key).toBe(store);
      expect(resolver.ownerForOpenCode('opencode-go/kimi-k2').key).toBe(store);
    });

    it('does not read the Go key from auth.json in the shared data directory', () => {
      const h = harness({ fileContent: GO_AUTH });
      expect(h.resolver.ownerForOpenCode().key).toBe(
        cliStoreOwnerKey('opencode', dataDir()),
      );
      expect(h.readFile).not.toHaveBeenCalledWith(
        join(dataDir(), 'auth.json'),
        'utf8',
      );
    });
  });

  describe('ownerForAntigravity', () => {
    it('uses the stable CLI-store key without reading account metadata', () => {
      const h = harness({
        fileContent: JSON.stringify({ active: 'first@example.test' }),
      });
      h.readFile.mockClear();
      const owner = h.resolver.ownerForAntigravity();
      expect(owner).toEqual(h.resolver.ownerForCliStore('antigravity'));
      expectRestorable(owner);
      expect(h.readFile).not.toHaveBeenCalled();
    });

    it('constructs through tsyringe with all injected dependencies registered', () => {
      const child = container.createChildContainer();
      const logger = createMockLogger();
      const probe = {
        readAccount: jest.fn(async () => null),
        readPlanUsage: jest.fn(async () => null),
        readAccountForRoute: jest.fn(),
        readPlanUsageForRoute: jest.fn(),
        sessionRoute: jest.fn(() => null),
      } satisfies SessionQuotaProbe;
      child.registerInstance(TOKENS.LOGGER, logger as unknown as Logger);
      child.registerInstance(TOKENS.AUTH_SECRETS_SERVICE, {
        getProviderKey: jest.fn(async () => undefined),
      } as unknown as IAuthSecretsService);
      child.registerInstance(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE, probe);
      child.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE, {
        currentOwnerKey: () => null,
      });
      child.registerInstance(
        AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER,
        new CodexHomeResolver(resolve('synthetic-codex-home')),
      );
      child.registerInstance(ClaudeAmbientLoginStatusReader, {
        accountIdentity: async () => null,
      } as unknown as ClaudeAmbientLoginStatusReader);

      expect(child.resolve(ProviderOwnerResolver)).toBeInstanceOf(
        ProviderOwnerResolver,
      );
    });

    it.each([
      ['missing', { fileReadFails: true }],
      ['invalid', { fileContent: '{not json' }],
      [
        'empty active',
        { fileContent: JSON.stringify({ active: '', old: [] }) },
      ],
    ])(
      'falls back to the CLI store when the account file is %s',
      (_case, options) => {
        const { resolver } = harness(options);

        expect(resolver.ownerForAntigravity()).toEqual(
          resolver.ownerForCliStore('antigravity'),
        );
      },
    );

    it('never serializes or logs the active account email', () => {
      const email = 'antigravity-private@example.test';
      const { resolver, logger } = harness({
        fileContent: JSON.stringify({ active: email, old: [] }),
      });
      const owner = resolver.ownerForAntigravity();

      expect(JSON.stringify(owner)).not.toContain(email);
      expect(
        JSON.stringify([
          (logger.debug as jest.Mock).mock.calls,
          (logger.info as jest.Mock).mock.calls,
          (logger.warn as jest.Mock).mock.calls,
          (logger.error as jest.Mock).mock.calls,
        ]),
      ).not.toContain(email);
    });

    it('does not verify a Windows ACP profile from existence alone', () => {
      const { resolver } = harness();
      const previousHome = process.env['HOME'];
      const previousUserProfile = process.env['USERPROFILE'];
      process.env['HOME'] = 'C:\\isolated';
      process.env['USERPROFILE'] = 'C:\\Users\\dev';
      try {
        const launch = resolver.ownerForAntigravityAcpLaunch(
          { HOME: 'C:\\isolated', USERPROFILE: 'C:\\Users\\dev' },
          (path) => path === 'C:\\Users\\dev\\.gemini\\google_accounts.json',
          'win32',
        );
        expect(launch.providerId).toBe('antigravity');
        expect(launch.identityKind).toBe('unknown');
        expect(launch.key).not.toBe(
          cliStoreOwnerKey('antigravity', 'C:\\isolated\\.gemini'),
        );
      } finally {
        if (previousHome === undefined) delete process.env['HOME'];
        else process.env['HOME'] = previousHome;
        if (previousUserProfile === undefined)
          delete process.env['USERPROFILE'];
        else process.env['USERPROFILE'] = previousUserProfile;
      }
    });

    it('marks ACP launches unverified when the launch profile lacks account files or has external overrides', () => {
      const { resolver } = harness();
      const unverifiedEmpty = resolver.ownerForAntigravityAcpLaunch(
        { HOME: '/isolated' },
        () => false,
        'linux',
        'agent-1',
      );
      expect(unverifiedEmpty.providerId).toBe('antigravity');
      expect(unverifiedEmpty.identityKind).toBe('unknown');

      const unverifiedExternal = resolver.ownerForAntigravityAcpLaunch(
        { HOME: '/isolated', ANTIGRAVITY_HOME: '/shared/.gemini' },
        () => true,
        'linux',
        'agent-2',
      );
      expect(unverifiedExternal.providerId).toBe('antigravity');
      expect(unverifiedExternal.identityKind).toBe('unknown');

      expect(unverifiedEmpty.key).not.toBe(unverifiedExternal.key);
    });
  });

  describe('ownerForSession', () => {
    it('native: the Claude account read from that session', async () => {
      const { resolver, probe } = harness({
        route: { providerId: 'anthropic', routeKind: 'native' },
        account: { email: EMAIL, organization: 'Org' },
      });
      const ref = await resolver.ownerForSession('s1');
      expect(probe.readAccount).toHaveBeenCalledWith('s1');
      expect(ref.key).toBe(accountOwnerKey('anthropic', `${EMAIL}\0Org`));
    });

    it('native without an account: unknown, keyed by the session', async () => {
      const { resolver } = harness({
        route: { providerId: 'anthropic', routeKind: 'native' },
      });
      const ref = await resolver.ownerForSession('s1');
      expect(ref.key).toBe(unknownOwnerKey('anthropic', 'session:s1'));
      expect(resolver.detailsFor(ref)).toEqual({
        unknownReason: 'unresolved-route',
        confirmedMissingEmail: false,
        nativeClaudeRoute: true,
      });
    });

    it('marks a returned account without email as confirmed', async () => {
      const { resolver } = harness({
        route: { providerId: 'anthropic', routeKind: 'native' },
        account: { organization: 'Org' },
      });
      const owner = await resolver.ownerForSession('s1');
      expect(resolver.detailsFor(owner)).toMatchObject({
        unknownReason: 'missing-account-email',
        confirmedMissingEmail: true,
        nativeClaudeRoute: true,
      });
      expectRestorable(owner);
    });

    it.each(['anthropic', 'claude-cli'])(
      'keeps the owner prefix for an unresolved %s route',
      async (providerId) => {
        const { resolver } = harness({
          route: { providerId, routeKind: 'unknown' },
        });
        const owner = await resolver.ownerForSession('s1');
        expect(owner.key).toBe(unknownOwnerKey('anthropic', 'session:s1'));
        expect(resolver.detailsFor(owner)).toMatchObject({
          unknownReason: 'unresolved-route',
          nativeClaudeRoute: true,
        });
      },
    );

    it('direct-key: the dedicated apiKey credential, not a provider-key slot', async () => {
      const { resolver, getProviderKey, getCredential } = harness({
        route: { providerId: 'anthropic', routeKind: 'direct-key' },
        apiKeyCredential: SECRET,
      });
      expect((await resolver.ownerForSession('s1')).key).toBe(
        credentialOwnerKey('anthropic', SECRET),
      );
      expect(getCredential).toHaveBeenCalledWith('apiKey');
      expect(getProviderKey).not.toHaveBeenCalledWith('anthropic');
    });

    it('proxy: the stored key the proxy sends', async () => {
      const { resolver } = harness({
        route: { providerId: 'ollama-cloud', routeKind: 'proxy' },
        keys: { 'ollama-cloud': SECRET },
      });
      expect((await resolver.ownerForSession('s1')).key).toBe(
        credentialOwnerKey('ollama-cloud', SECRET),
      );
    });

    it('cloud-direct proxy with no provider id resolves to the Ollama Cloud key', async () => {
      const { resolver, getProviderKey } = harness({
        route: {
          providerId: null,
          routeKind: 'proxy',
          baseUrlHost: 'ollama.com',
        },
        keys: { 'ollama-cloud': SECRET },
      });
      expect((await resolver.ownerForSession('s1')).key).toBe(
        credentialOwnerKey('ollama-cloud', SECRET),
      );
      expect(getProviderKey).toHaveBeenCalledWith('ollama-cloud');
    });

    it.each([
      ['ambiguous daemon', '127.0.0.1'],
      ['plain local Ollama', undefined],
      ['unrelated proxy', 'proxy.example.test'],
    ])(
      '%s with no provider evidence stays unknown',
      async (_name, baseUrlHost) => {
        const { resolver, getProviderKey } = harness({
          route: {
            providerId: null,
            routeKind: 'proxy',
            ...(baseUrlHost && { baseUrlHost }),
          },
        });
        expect((await resolver.ownerForSession('s1')).key).toBe(
          unknownOwnerKey('unknown', 'session:s1'),
        );
        expect(getProviderKey).not.toHaveBeenCalled();
      },
    );

    it('Codex proxy: the Codex account home, never a stored key', async () => {
      const known = accountOwnerKey('openai-codex', `home\0${EMAIL}`);
      const { resolver, getProviderKey } = harness({
        route: { providerId: 'openai-codex', routeKind: 'proxy' },
        codexOwnerKey: known,
      });
      expect((await resolver.ownerForSession('s1')).key).toBe(known);
      expect(getProviderKey).not.toHaveBeenCalled();
    });

    it.each([
      ['no record', null, 'unknown'],
      [
        'no route',
        { providerId: null, routeKind: 'unknown' } as const,
        'unknown',
      ],
      [
        'proxy without a provider id',
        { providerId: null, routeKind: 'proxy' } as const,
        'unknown',
      ],
    ])(
      '%s: unknown, keyed by the session',
      async (_name, route, providerId) => {
        const { resolver, probe } = harness({ route });
        const ref = await resolver.ownerForSession('s9');
        expect(ref.key).toBe(unknownOwnerKey(providerId, 'session:s9'));
        expect(probe.readAccount).not.toHaveBeenCalled();
        expectRestorable(ref);
      },
    );
  });

  it('never puts identity material into a ref or a log', async () => {
    const { resolver, logger } = harness({
      route: { providerId: 'anthropic', routeKind: 'native' },
      account: { email: EMAIL, organization: 'Org' },
      keys: { 'ollama-cloud': SECRET },
    });
    const refs = [
      await resolver.ownerForSession('s1'),
      await resolver.ownerForProviderKey('ollama-cloud'),
    ];
    const serialized = JSON.stringify({ refs, logger });
    expect(serialized).not.toContain(EMAIL);
    expect(serialized).not.toContain(SECRET);
  });
});

describe('Codex explicit-home owner resolution', () => {
  it('shares the default unknown owner key with lexical aliases of the default home', () => {
    const { resolver, codexHome } = harness();
    const aliases = [
      `${codexHome.path}/`,
      `${codexHome.path}/../synthetic-codex-home`,
    ];
    if (process.platform === 'win32') {
      aliases.push(
        codexHome.path.toUpperCase(),
        codexHome.path.replace(/\\/g, '/'),
      );
    }
    for (const home of aliases) {
      expect(resolver.ownerForCodexHome(home).key).toBe(
        resolver.ownerForCodexHome().key,
      );
    }
  });

  it('keeps invalid homes unknown without throwing or merging into the default', () => {
    const { resolver } = harness();
    const home = 'relative-home';
    expect(resolver.ownerForCodexHome(home).key).toBe(
      unknownOwnerKey('openai-codex', home),
    );
    expect(resolver.ownerForCodexHome(home).key).not.toBe(
      resolver.ownerForCodexHome().key,
    );
  });

  it('never substitutes the default owner and reads the requested home', async () => {
    const home = resolve('explicit-codex-home');
    const defaultKey = accountOwnerKey('openai-codex', 'default-account');
    const explicitKey = accountOwnerKey('openai-codex', 'explicit-account');
    const h = harness({
      codexOwnerKey: defaultKey,
      explicitHome: home,
      explicitOwnerKey: explicitKey,
    });
    expect(h.resolver.ownerForCodexHome(home).key).toBe(
      unknownOwnerKey('openai-codex', home),
    );
    expect(h.resolver.ownerForCodexHome().key).toBe(defaultKey);
    await expect(h.resolver.resolveCodexHomeOwner(home)).resolves.toMatchObject(
      { key: explicitKey },
    );
    expect(h.codexAccountUsage.getAccountUsage).toHaveBeenCalledWith({ home });
    expect(h.resolver.ownerForCodexHome(home).key).toBe(explicitKey);
    expect(h.resolver.ownerForCodexHome().key).toBe(defaultKey);
    await h.resolver.resolveCodexHomeOwner(home);
    expect(h.codexAccountUsage.getAccountUsage).toHaveBeenCalledTimes(1);
  });

  it('keeps an unreadable explicit home unknown after its read', async () => {
    const home = resolve('unknown-codex-home');
    const h = harness({
      codexOwnerKey: accountOwnerKey('openai-codex', 'default-account'),
    });
    await expect(h.resolver.resolveCodexHomeOwner(home)).resolves.toMatchObject(
      {
        key: unknownOwnerKey('openai-codex', home),
        identityKind: 'unknown',
      },
    );
    expect(h.codexAccountUsage.getAccountUsage).toHaveBeenCalledWith({ home });
  });
});

describe('native Gemini API key ownership (D-12)', () => {
  const FIRST = 'sentinel-gemini-key-first';
  const SECOND = 'sentinel-gemini-key-second';
  const geminiRoute: SessionQuotaRoute = {
    routeKind: 'direct-key',
    providerId: 'gemini-api',
  } as SessionQuotaRoute;

  function expectNoSentinel(value: unknown): void {
    expect(JSON.stringify(value)).not.toContain('sentinel');
    expect(JSON.stringify(value)).not.toContain(FIRST.slice(0, 8));
  }

  it('keeps gemini-api apart from the Antigravity catalogue id', () => {
    expect(normaliseOwnerProviderId('gemini-api')).toBe('gemini-api');
    const { resolver } = harness();
    const owner = resolver.ownerForCredential('gemini-api', FIRST);
    expect(owner).toEqual(
      quotaOwnerRefFromKey(credentialOwnerKey('gemini-api', FIRST)),
    );
    expect(owner.providerId).toBe('gemini-api');
    expect(owner.label).toBe('Gemini API key');
    expectRestorable(owner);
    expectNoSentinel(owner);
  });

  it('keeps the launch-bound owner when the stored key is replaced', async () => {
    const keys = { antigravity: FIRST };
    const { resolver, getProviderKey } = harness({ keys });
    const launched = resolver.ownerForCredential('gemini-api', FIRST);
    keys.antigravity = SECOND;
    expect(launched.key).toBe(credentialOwnerKey('gemini-api', FIRST));
    expect(getProviderKey).not.toHaveBeenCalled();
    const current = await resolver.ownerForProviderKey('gemini-api');
    expect(getProviderKey).toHaveBeenCalledWith('antigravity');
    expect(getProviderKey).not.toHaveBeenCalledWith('gemini-api');
    expect(current.key).toBe(credentialOwnerKey('gemini-api', SECOND));
    expectNoSentinel([launched, current]);
  });

  it('leaves a gemini-api session unattributed without reading the slot', async () => {
    const { resolver, getProviderKey } = harness({
      keys: { antigravity: FIRST },
      route: geminiRoute,
    });
    const owner = await resolver.ownerForSession('session-1');
    expect(owner.key).toBe(unknownOwnerKey('gemini-api', 'session:session-1'));
    expect(resolver.detailsFor(owner).unknownReason).toBe('unresolved-route');
    expect(getProviderKey).not.toHaveBeenCalled();
    expectNoSentinel(owner);
  });

  it.each(['antigravity-cli', 'antigravity'])(
    'never reads a saved Gemini key for %s',
    async (providerId) => {
      const { resolver, getProviderKey } = harness({
        keys: { antigravity: FIRST, 'antigravity-cli': FIRST },
      });
      const owner = await resolver.ownerForProviderKey(providerId);
      expect(owner.identityKind).toBe('unknown');
      expect(getProviderKey).not.toHaveBeenCalled();
      expectNoSentinel(owner);
    },
  );

  it('keeps a failed key read out of logs and the owner', async () => {
    const { resolver, logger } = harness({ keyReadFails: true });
    const owner = await resolver.ownerForProviderKey('gemini-api');
    expect(owner.identityKind).toBe('unknown');
    expectNoSentinel([owner, logger.warn.mock.calls]);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(SECRET);
  });

  it.each(['gemini-api', 'antigravity'])(
    'refuses %s as a generic plan key without reading it',
    async (providerId) => {
      const getProviderKey = jest.fn(async () => FIRST);
      const source = new PlanCredentialSource(
        createMockLogger() as unknown as Logger,
        { getProviderKey } as unknown as IAuthSecretsService,
      );
      await expect(
        source.resolve({ kind: 'provider-key', providerId }),
      ).resolves.toEqual({ kind: 'unavailable', status: 'unsupported-auth' });
      expect(getProviderKey).not.toHaveBeenCalled();
    },
  );
});
