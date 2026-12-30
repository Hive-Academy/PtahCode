/**
 * Lane owner resolver (TASK_2026_596, Component 10; Decision 3, Decision 10).
 *
 * The hashing itself belongs to `ProviderOwnerResolver` and is pinned by its
 * own spec; this one pins which owner a lane gets and the upgrade-only rule.
 */
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import type { QuotaOwnerRef } from '@ptah-extension/shared';
import {
  LaneOwnerResolver,
  upgradeQuotaOwner,
  type LaneOwnerSource,
} from './lane-owner.resolver';

const ref = (
  providerId: string,
  identityKind: QuotaOwnerRef['identityKind'],
  fp = '0123456789abcdef',
): QuotaOwnerRef => ({
  key: `${providerId}#${identityKind}:${fp}`,
  providerId,
  identityKind,
  label: 'Provider owner',
});

function createResolver(): {
  resolver: LaneOwnerResolver;
  owners: jest.Mocked<LaneOwnerSource>;
  logger: jest.Mocked<Logger>;
} {
  const owners = {
    ownerForCodexHome: jest.fn(() => ref('openai-codex', 'account')),
    ownerForCodexApiHome: jest.fn(() => ref('codex-api', 'unknown')),
    codexApiSpendOwnerKey: jest.fn(() => ref('openai-codex', 'unknown').key),
    resolveCodexHomeOwner: jest.fn(async () =>
      ref('openai-codex', 'account', 'aaaaaaaaaaaaaaaa'),
    ),
    ownerForOpenCode: jest.fn(() => ref('opencode-go', 'cli-store')),
    ownerForCliStore: jest.fn((cli: string) => ref(cli, 'cli-store')),
    ownerForAntigravity: jest.fn(() => ref('antigravity', 'account')),
    ownerForClaudeAccount: jest.fn(() => ref('anthropic', 'account')),
    resolveClaudeCliOwner: jest.fn(async () => ref('anthropic', 'account')),
    ownerForPtahCli: jest.fn(async () => ref('ollama-cloud', 'credential')),
  } as unknown as jest.Mocked<LaneOwnerSource>;
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
  return { resolver: new LaneOwnerResolver(logger, owners), owners, logger };
}

describe('LaneOwnerResolver', () => {
  it('keeps historical and dedicated API spend on the same home after credential rotation', async () => {
    const { resolver, owners } = createResolver();
    const historic = resolver.ownerForLane('codex', undefined, 'codex-api');
    const spendKey = resolver.codexApiSpendOwnerKey();
    const replacement = ref('codex-api', 'credential', 'aaaaaaaaaaaaaaaa');
    expect(
      resolver.ownerForLane('codex-api', undefined, undefined, replacement),
    ).toEqual(historic);
    await expect(resolver.resolveOwnerForLane('codex-api')).resolves.toEqual(
      historic,
    );
    await expect(
      resolver.resolveOwnerForLane('codex', undefined, 'codex-api'),
    ).resolves.toEqual(historic);
    expect(resolver.codexApiSpendOwnerKey()).toBe(spendKey);
    expect(owners.ownerForCodexApiHome).toHaveBeenCalledTimes(4);
    expect(owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
    expect(owners.ownerForCodexHome).not.toHaveBeenCalled();
  });

  it('gives a codex lane the owner of the shared CODEX_HOME', () => {
    const { resolver, owners } = createResolver();

    expect(resolver.ownerForLane('codex')).toEqual(
      ref('openai-codex', 'account'),
    );
    expect(owners.ownerForCodexHome).toHaveBeenCalledTimes(1);
  });

  it('gives an opencode lane the OpenCode owner for its model', () => {
    const { resolver, owners } = createResolver();

    expect(resolver.ownerForLane('opencode')).toEqual(
      ref('opencode-go', 'cli-store'),
    );
    expect(owners.ownerForOpenCode).toHaveBeenLastCalledWith(undefined);
    resolver.ownerForLane('opencode', 'opencode/grok-code');
    expect(owners.ownerForOpenCode).toHaveBeenLastCalledWith(
      'opencode/grok-code',
    );
    expect(owners.ownerForCliStore).not.toHaveBeenCalled();
  });

  it.each(['grok', 'kimi'] as const)(
    'uses the %s CLI-store owner for lane usage',
    (cli) => {
      const { resolver, owners } = createResolver();

      expect(resolver.ownerForLane(cli)).toEqual(ref(cli, 'cli-store'));
      expect(owners.ownerForCliStore).toHaveBeenCalledWith(cli);
    },
  );

  it('reads the Codex account before answering a lookup', async () => {
    const { resolver, owners } = createResolver();

    await expect(resolver.resolveOwnerForLane('codex')).resolves.toEqual(
      ref('openai-codex', 'account', 'aaaaaaaaaaaaaaaa'),
    );
    expect(owners.resolveCodexHomeOwner).toHaveBeenCalledTimes(1);
    expect(owners.ownerForCodexHome).not.toHaveBeenCalled();
  });

  it('answers a lookup for other lanes with the spawn rule and its model', async () => {
    const { resolver, owners } = createResolver();

    await expect(
      resolver.resolveOwnerForLane('opencode', 'opencode-go/kimi-k2'),
    ).resolves.toEqual(ref('opencode-go', 'cli-store'));
    expect(owners.ownerForOpenCode).toHaveBeenCalledWith('opencode-go/kimi-k2');
    await expect(resolver.resolveOwnerForLane('cursor')).resolves.toBe(
      undefined,
    );
    expect(owners.resolveCodexHomeOwner).not.toHaveBeenCalled();
  });

  it('answers a lookup with no owner, and logs no detail, when the Codex read rejects', async () => {
    const { resolver, owners, logger } = createResolver();
    owners.resolveCodexHomeOwner.mockRejectedValue(
      new RangeError('secret-bearing message'),
    );

    await expect(resolver.resolveOwnerForLane('codex')).resolves.toBe(
      undefined,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      '[LaneOwnerResolver] lane owner lookup failed',
      { cli: 'codex', errorName: 'RangeError' },
    );
  });

  it('gives uncaptured Antigravity lanes distinct unknown owners', () => {
    const { resolver, owners } = createResolver();

    const first = resolver.ownerForLane('antigravity');
    const second = resolver.ownerForLane('antigravity');
    expect(first?.identityKind).toBe('unknown');
    expect(second?.key).not.toBe(first?.key);
    expect(
      upgradeQuotaOwner(first, ref('antigravity', 'cli-store')),
    ).toBeUndefined();
    expect(owners.ownerForAntigravity).not.toHaveBeenCalled();
    expect(owners.ownerForCliStore).not.toHaveBeenCalled();
  });

  it('keeps captured owners when the host store changes after launch', () => {
    const { resolver, owners } = createResolver();
    const first = ref('antigravity', 'unknown', '1111111111111111');
    const second = ref('antigravity', 'unknown', '2222222222222222');
    const capturedStore = ref('antigravity', 'cli-store', '3333333333333333');
    owners.ownerForAntigravity.mockReturnValue(
      ref('antigravity', 'cli-store', '4444444444444444'),
    );
    for (const captured of [first, second, capturedStore]) {
      expect(
        resolver.ownerForLane('antigravity', undefined, undefined, captured),
      ).toEqual(captured);
      expect(
        upgradeQuotaOwner(captured, owners.ownerForAntigravity()),
      ).toBeUndefined();
    }
    expect(first.key).not.toBe(second.key);
  });

  it('uses the verified launchOwner for antigravity-cli ACP lanes', () => {
    const { resolver, owners } = createResolver();
    const launchOwner = ref('antigravity', 'unknown', 'fedcba9876543210');

    expect(
      resolver.ownerForLane(
        'antigravity',
        'gemini-4-neon-high',
        'antigravity-cli',
        launchOwner,
      ),
    ).toEqual(launchOwner);
    expect(owners.ownerForAntigravity).not.toHaveBeenCalled();

    // A Gemini API credential owner cannot be passed off as an antigravity-cli owner.
    const apiOwner = ref('gemini-api', 'credential');
    expect(
      resolver.ownerForLane(
        'antigravity',
        'gemini-4-neon-high',
        'antigravity-cli',
        apiOwner,
      ),
    ).toMatchObject({ providerId: 'antigravity', identityKind: 'unknown' });
  });

  it('does not recover a missing launch owner from ambient evidence', () => {
    const { resolver, owners } = createResolver();
    const acpOwner = ref('antigravity', 'unknown', '1111222233334444');
    owners.ownerForAntigravityAcpLaunch = jest.fn(() => acpOwner);

    expect(
      resolver.ownerForLane('antigravity', undefined, 'antigravity-cli'),
    ).toMatchObject({ identityKind: 'unknown' });
    expect(owners.ownerForAntigravityAcpLaunch).not.toHaveBeenCalled();
    expect(owners.ownerForAntigravity).not.toHaveBeenCalled();
  });

  it('reads the Claude CLI login before answering its lookup', async () => {
    const { resolver, owners } = createResolver();

    await expect(resolver.resolveOwnerForLane('claude')).resolves.toEqual(
      ref('anthropic', 'account'),
    );
    expect(owners.resolveClaudeCliOwner).toHaveBeenCalledTimes(1);
  });

  it('answers a Claude lookup with no owner, and logs no detail, when the read rejects', async () => {
    const { resolver, owners, logger } = createResolver();
    owners.resolveClaudeCliOwner.mockRejectedValue(
      new RangeError('secret-bearing message'),
    );

    await expect(resolver.resolveOwnerForLane('claude')).resolves.toBe(
      undefined,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      '[LaneOwnerResolver] lane owner lookup failed',
      { cli: 'claude', errorName: 'RangeError' },
    );
  });

  it('keeps the Copilot owner unknown without a credential lookup', () => {
    const { resolver, owners } = createResolver();
    expect(resolver.ownerForLane('copilot')).toMatchObject({
      providerId: 'copilot-cli',
      identityKind: 'unknown',
    });
    expect(owners.ownerForCliStore).not.toHaveBeenCalled();
  });

  it.each(['ptah-cli', 'cursor', 'pi'] as const)(
    'gives a %s lane no owner at spawn',
    (cli) => {
      const { resolver, owners } = createResolver();

      expect(resolver.ownerForLane(cli)).toBeUndefined();
      expect(owners.ownerForCodexHome).not.toHaveBeenCalled();
      expect(owners.ownerForCliStore).not.toHaveBeenCalled();
    },
  );

  it('answers no owner, and logs no detail, when the lookup throws', () => {
    const { resolver, owners, logger } = createResolver();
    owners.ownerForCodexHome.mockImplementation(() => {
      throw new TypeError('secret-bearing message');
    });

    expect(resolver.ownerForLane('codex')).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      '[LaneOwnerResolver] lane owner lookup failed',
      { cli: 'codex', errorName: 'TypeError' },
    );
  });

  it('keys a ptah-cli Claude lane by its own account, falling back to the run', () => {
    const { resolver, owners } = createResolver();
    const account = { email: 'a@example.com', organization: 'org' };

    resolver.ownerForClaudeLane(
      account as Parameters<LaneOwnerResolver['ownerForClaudeLane']>[0],
      'agent-7',
    );

    expect(owners.ownerForClaudeAccount).toHaveBeenCalledWith(
      account,
      'run:agent-7',
    );
  });

  it('resolves a ptah-cli lane key through the stored-key owner', async () => {
    const { resolver, owners } = createResolver();

    await expect(
      resolver.ownerForPtahCliKey('cli-1', 'ollama-cloud'),
    ).resolves.toEqual(ref('ollama-cloud', 'credential'));
    expect(owners.ownerForPtahCli).toHaveBeenCalledWith(
      'cli-1',
      'ollama-cloud',
    );
  });
});

describe('LaneOwnerResolver remembered lane owners', () => {
  it('returns the last known owner of a lane, keyed by cli and ptahCliId', () => {
    const { resolver } = createResolver();
    const first = ref('anthropic', 'account');
    const second = ref('anthropic', 'account', 'ffffffffffffffff');

    resolver.rememberLaneOwner({ cli: 'ptah-cli', ptahCliId: 'a' }, first);
    resolver.rememberLaneOwner({ cli: 'ptah-cli', ptahCliId: 'b' }, second);

    expect(resolver.lastLaneOwner({ cli: 'ptah-cli', ptahCliId: 'a' })).toBe(
      first,
    );
    expect(resolver.lastLaneOwner({ cli: 'ptah-cli', ptahCliId: 'b' })).toBe(
      second,
    );
    expect(resolver.lastLaneOwner({ cli: 'ptah-cli' })).toBeUndefined();
  });

  it('never remembers an unknown owner', () => {
    const { resolver } = createResolver();
    const known = ref('anthropic', 'account');
    const lane = { cli: 'ptah-cli', ptahCliId: 'a' } as const;

    resolver.rememberLaneOwner(lane, ref('anthropic', 'unknown'));
    expect(resolver.lastLaneOwner(lane)).toBeUndefined();
    resolver.rememberLaneOwner(lane, known);
    resolver.rememberLaneOwner(lane, ref('anthropic', 'unknown'));
    expect(resolver.lastLaneOwner(lane)).toBe(known);
  });

  it('keeps at most 64 lanes, dropping the least recently written', () => {
    const { resolver } = createResolver();
    const lane = (index: number) =>
      ({ cli: 'ptah-cli', ptahCliId: `agent-${index}` }) as const;
    for (let index = 0; index < 64; index += 1) {
      resolver.rememberLaneOwner(lane(index), ref('anthropic', 'account'));
    }
    // Re-writing lane 0 makes lane 1 the oldest.
    resolver.rememberLaneOwner(lane(0), ref('anthropic', 'account'));
    resolver.rememberLaneOwner(lane(64), ref('anthropic', 'account'));

    expect(resolver.lastLaneOwner(lane(0))).toBeDefined();
    expect(resolver.lastLaneOwner(lane(1))).toBeUndefined();
    expect(resolver.lastLaneOwner(lane(64))).toBeDefined();
  });
});

describe('upgradeQuotaOwner', () => {
  const known = ref('openai-codex', 'account');
  const unknown = ref('openai-codex', 'unknown');

  it('takes any candidate when there is no owner yet', () => {
    expect(upgradeQuotaOwner(undefined, unknown)).toBe(unknown);
    expect(upgradeQuotaOwner(undefined, known)).toBe(known);
  });

  it('upgrades unknown to known', () => {
    expect(upgradeQuotaOwner(unknown, known)).toBe(known);
  });

  it('never replaces unknown with another unknown', () => {
    expect(
      upgradeQuotaOwner(
        unknown,
        ref('openai-codex', 'unknown', 'ffffffffffffffff'),
      ),
    ).toBeUndefined();
  });

  it('never overwrites a known owner', () => {
    expect(
      upgradeQuotaOwner(
        known,
        ref('openai-codex', 'account', 'ffffffffffffffff'),
      ),
    ).toBeUndefined();
    expect(upgradeQuotaOwner(known, unknown)).toBeUndefined();
  });

  it('ignores an absent candidate', () => {
    expect(upgradeQuotaOwner(unknown, undefined)).toBeUndefined();
  });

  // TASK_2026_616, D2: a cli-store owner may move to the account of the same
  // provider; any other known owner is still never replaced.
  it('keeps an Antigravity launch store fixed for the run', () => {
    const store = ref('antigravity', 'cli-store');
    const account = ref('antigravity', 'account');

    expect(upgradeQuotaOwner(store, account)).toBeUndefined();
  });

  it('never upgrades a cli-store owner to an account of another provider', () => {
    expect(
      upgradeQuotaOwner(
        ref('antigravity', 'cli-store'),
        ref('openai-codex', 'account'),
      ),
    ).toBeUndefined();
  });

  it('never upgrades a cli-store owner to a credential or another cli-store', () => {
    const store = ref('antigravity', 'cli-store');

    expect(upgradeQuotaOwner(store, ref('antigravity', 'credential'))).toBe(
      undefined,
    );
    expect(
      upgradeQuotaOwner(
        store,
        ref('antigravity', 'cli-store', 'ffffffffffffffff'),
      ),
    ).toBeUndefined();
  });

  it('never overwrites one account with another', () => {
    expect(
      upgradeQuotaOwner(
        ref('antigravity', 'account'),
        ref('antigravity', 'account', 'ffffffffffffffff'),
      ),
    ).toBeUndefined();
  });
});
