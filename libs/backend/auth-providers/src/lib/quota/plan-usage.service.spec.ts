import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  runFallbackUsage,
  type FallbackProcess,
} from './readers/fallback-usage.runner';
import { FRESHNESS_MS } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IStateStorage } from '@ptah-extension/platform-core';
import type { ClaudePlanUsage } from '@ptah-extension/agent-sdk';
import type { CodexAccountUsageResult } from '../providers/codex/codex-provider.types';
import {
  PlanLimitLedgerService,
  type PlanLimitProxyObservations,
  type PlanLimitSessionOwnerResolver,
  type PlanLimitSignalSource,
} from './plan-limit-ledger.service';
import { PLAN_LIMIT_LEDGER_STORAGE_KEY } from './plan-limit-ledger.persistence';
import {
  PlanSecret,
  type PlanCredentialResolution,
} from './plan-credential.source';
import {
  PLAN_USAGE_CACHE_TTL_MS,
  PLAN_USAGE_MAX_OWNERS,
  PlanUsageService,
} from './plan-usage.service';
import {
  accountOwnerKey,
  antigravityCliStoreOwnerKey,
  cliStoreOwnerKey,
  credentialOwnerKey,
  quotaOwnerRefFromKey,
  unknownOwnerKey,
} from './provider-owner.resolver';
import type {
  PlanOwnerTarget,
  PlanUsageReader,
  PlanUsageReading,
} from './readers/plan-usage-reader.types';
import {
  readAntigravityCliUsage,
  resetAntigravityCliUsageForTests,
} from './readers/antigravity-cli-usage.source';
import { parseAntigravityUsageTsv } from './readers/antigravity-usage.parser';
import { ANTIGRAVITY_USAGE_FIXTURE } from './readers/antigravity-usage.fixture';
import { mapClaudePlanUsage } from './readers/claude-plan-usage.reader';
import * as grokPlanUsageReader from './readers/grok-plan-usage.reader';

const T0 = Date.UTC(2026, 9, 4, 12, 0, 0);
const SECRET = 'sk-plan-usage-secret-123';
const RESET_SECONDS = Math.floor(Date.UTC(2026, 9, 4, 17, 0, 0) / 1000);

const CLAUDE_A = quotaOwnerRefFromKey(accountOwnerKey('anthropic', 'a@x\0'));
const CODEX_A = quotaOwnerRefFromKey(accountOwnerKey('openai-codex', 'h\0a@x'));
const CODEX_B = quotaOwnerRefFromKey(accountOwnerKey('openai-codex', 'h\0b@x'));
const CODEX_HOME = quotaOwnerRefFromKey(unknownOwnerKey('openai-codex', 'h'));
const OPENCODE = quotaOwnerRefFromKey(
  credentialOwnerKey('opencode-go', 'oc-key'),
);

function claudeTarget(sessionId = 's-1'): PlanOwnerTarget {
  return {
    providerId: 'anthropic',
    ownerRef: CLAUDE_A,
    sessionHandle: { kind: 'session', sessionId },
  };
}

function codexTarget(ownerRef = CODEX_A): PlanOwnerTarget {
  return { providerId: 'openai-codex', ownerRef };
}

function codexOwner(index: number) {
  return quotaOwnerRefFromKey(
    accountOwnerKey('openai-codex', `home\0owner-${index}@example.test`),
  );
}

function claudeUsage(fiveHourPercent = 42): ClaudePlanUsage {
  return {
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: {
      five_hour: {
        utilization: fiveHourPercent,
        resets_at: '2026-10-04T15:00:00Z',
      },
    },
  } as unknown as ClaudePlanUsage;
}

function codexAvailable(fetchedAt: number): CodexAccountUsageResult {
  return {
    status: 'available',
    providerId: 'openai-codex',
    fetchedAt,
    account: { planType: 'plus' },
    quota: {
      primary: {
        usedPercent: 37,
        windowDurationMins: 300,
        resetsAt: RESET_SECONDS,
      },
    },
    activity: { lifetimeTokens: '1', dailyUsage: [] },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness(storageOverride?: IStateStorage) {
  let clock = T0;
  const now = () => clock;
  const logger = createMockLogger();
  const storage =
    storageOverride ??
    ({
      get: () => undefined,
      update: async () => undefined,
      keys: () => [],
    } as unknown as IStateStorage);
  const signals: PlanLimitSignalSource = { register: () => () => undefined };
  const resolver: PlanLimitSessionOwnerResolver = {
    ownerForSession: async () => CLAUDE_A,
  };
  const proxies: PlanLimitProxyObservations = {
    onRateLimit: () => () => undefined,
    onSuccess: () => () => undefined,
  };
  const ledger = new PlanLimitLedgerService(
    logger as unknown as Logger,
    storage,
    signals,
    resolver,
    proxies,
    now,
  );
  const readPlanUsage = jest.fn<Promise<ClaudePlanUsage | null>, [string?]>(
    async () => claudeUsage(),
  );
  const getAccountUsage = jest.fn<
    Promise<CodexAccountUsageResult>,
    [{ refresh?: boolean; signal?: AbortSignal }?]
  >(async () => codexAvailable(clock));
  const resolve = jest.fn<Promise<PlanCredentialResolution>, [unknown]>(
    async () => ({ kind: 'available', secret: new PlanSecret(SECRET) }),
  );
  const cliReader = jest.fn(async (): Promise<PlanUsageReading> => ({
    status: 'no-usage-source',
    statusReason: 'cli-not-signed-in',
    windowSetEstablished: false,
    windows: [],
  }));
  const service = new PlanUsageService(
    logger as unknown as Logger,
    ledger,
    { resolve },
    { readPlanUsage },
    { getAccountUsage },
    now,
    cliReader,
  );
  return {
    service,
    ledger,
    logger,
    readPlanUsage,
    cliReader,
    getAccountUsage,
    resolve,
    advance: (ms: number) => {
      clock += ms;
    },
    time: () => clock,
  };
}

describe('PlanUsageService', () => {
  it('logs cache hits, joined flights, starts and each bypass without owner keys', async () => {
    const h = harness();
    const first = h.service.getOwnerSnapshot(codexTarget());
    const joined = h.service.getOwnerSnapshot(codexTarget());
    await Promise.all([first, joined]);
    await h.service.getOwnerSnapshot(codexTarget());
    await h.service.getOwnerSnapshot(codexTarget(), { refresh: true });
    h.advance(30_001);
    await h.service.getOwnerSnapshot(codexTarget());
    const named = {
      ...claudeTarget(),
      claudeRoute: { kind: 'named' } as PlanOwnerTarget['claudeRoute'],
    };
    await h.service.getOwnerSnapshot(named);
    await h.service.getOwnerSnapshot(named);
    const unsupported = {
      ...codexTarget(codexOwner(999)),
      providerId: 'unsupported',
    };
    await h.service.getOwnerSnapshot(unsupported);
    await h.service.getOwnerSnapshot(unsupported, { allowCliFallback: true });
    const lines = h.logger.debug.mock.calls.filter(
      ([message]) => message === '[PlanUsage] owner snapshot request',
    );
    expect(lines.map(([, payload]) => payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'flight-start', bypass: 'empty' }),
        expect.objectContaining({ outcome: 'flight-join', bypass: 'empty' }),
        expect.objectContaining({ outcome: 'cache-hit' }),
        expect.objectContaining({ bypass: 'refresh' }),
        expect.objectContaining({ bypass: 'expired' }),
        expect.objectContaining({ bypass: 'named-route' }),
        expect.objectContaining({ bypass: 'cli-fallback' }),
      ]),
    );
    expect(lines.slice(0, 3).map(([, payload]) => payload)).toEqual([
      expect.objectContaining({
        outcome: 'flight-start',
        hits: 0,
        joins: 0,
        starts: 1,
      }),
      expect.objectContaining({
        outcome: 'flight-join',
        hits: 0,
        joins: 1,
        starts: 1,
      }),
      expect.objectContaining({
        outcome: 'cache-hit',
        hits: 1,
        joins: 1,
        starts: 1,
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(CODEX_A.key);
    expect(JSON.stringify(lines)).not.toContain(CLAUDE_A.key);
  });
  it('backs off failed CLI probe reads per owner while preserving each live no-session result', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    const first = await h.service.getOwnerSnapshot(claudeTarget());
    const second = await h.service.getOwnerSnapshot(claudeTarget());
    expect(first).toMatchObject({ unavailableReason: 'no-open-session' });
    expect(second).toMatchObject({ unavailableReason: 'no-open-session' });
    expect(h.readPlanUsage).toHaveBeenCalledTimes(2);
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    const otherOwner = {
      ...claudeTarget(),
      ownerRef: quotaOwnerRefFromKey(
        accountOwnerKey('anthropic', 'other@fixture.test\0'),
      ),
    };
    await h.service.getOwnerSnapshot(otherOwner);
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    await h.service.getOwnerSnapshot(claudeTarget(), { refresh: true });
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    h.advance(30_000);
    await h.service.getOwnerSnapshot(claudeTarget());
    expect(h.cliReader).toHaveBeenCalledTimes(3);
  });
  it('falls back to CLI probe for a named route whose live reader has no open session', async () => {
    const h = harness();
    const { sessionHandle: _noSession, ...sessionless } = claudeTarget();
    const named: PlanOwnerTarget = {
      ...sessionless,
      claudeRoute: { kind: 'named' } as PlanOwnerTarget['claudeRoute'],
    };
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const snapshot = await h.service.getOwnerSnapshot(named);
    // Without a session handle the named live read never asks the probe.
    expect(h.readPlanUsage).not.toHaveBeenCalled();
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    expect(h.cliReader).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ claudeRoute: { kind: 'named' } }),
      }),
    );
    expect(snapshot).toMatchObject({
      status: 'available',
      source: 'provider-cli',
    });
  });
  it('takes a separate flight from the default account and passes the snapshotted profile to the CLI probe', async () => {
    const h = harness();
    const live = deferred<ClaudePlanUsage>();
    h.readPlanUsage.mockReturnValueOnce(live.promise);
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(17),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const claudeUsageDir = {
      kind: 'stored-profile-usage' as const,
      profileId: 'fixture',
      canonicalConfigDir: '/fixture/original',
    };
    // Keep the owner key equal so only the source distinguishes the two flights.
    const ambient = h.service.getOwnerSnapshot(claudeTarget());
    const stored = h.service.getOwnerSnapshot({
      providerId: 'anthropic',
      ownerRef: CLAUDE_A,
      claudeUsageDir,
    });
    expect(stored).not.toBe(ambient);
    claudeUsageDir.canonicalConfigDir = '/fixture/changed';
    live.resolve(claudeUsage(42));
    const [, storedSnapshot] = await Promise.all([ambient, stored]);

    expect(h.readPlanUsage).toHaveBeenCalledTimes(1);
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    expect(h.cliReader).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({
          claudeUsageDir: {
            ...claudeUsageDir,
            canonicalConfigDir: '/fixture/original',
          },
        }),
      }),
    );
    expect(storedSnapshot.windows[0]?.used).toEqual({
      kind: 'percent',
      percent: 17,
    });
  });
  const storedB: PlanOwnerTarget = {
    providerId: 'anthropic',
    ownerRef: quotaOwnerRefFromKey(accountOwnerKey('anthropic', 'b@x\0')),
    claudeUsageDir: {
      kind: 'stored-profile-usage',
      profileId: 'fixture',
      canonicalConfigDir: '/fixture/stored',
    },
  };

  it('keeps no-open-session and exposes a retryable idle probe cooldown', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    h.cliReader.mockRejectedValueOnce(new Error('offline'));
    for (const refresh of [false, true]) {
      await expect(
        h.service.getOwnerSnapshot(claudeTarget(), { refresh }),
      ).resolves.toMatchObject({
        unavailableReason: 'no-open-session',
        statusReason: 'cli-unavailable',
        retryAfter: T0 + 30_000,
      });
    }
    expect(h.cliReader).toHaveBeenCalledTimes(1);
  });

  it('keeps stored Claude parse failures on a local cooldown without advertising a retry', async () => {
    const h = harness();
    h.cliReader.mockResolvedValue({
      status: 'service-unavailable',
      statusReason: 'cli-parse-failed',
      windowSetEstablished: false,
      windows: [],
      retryAfter: T0 + 30_000,
    });
    for (const refresh of [false, true]) {
      const result = await h.service.getOwnerSnapshot(storedB, { refresh });
      expect(result.statusReason).toBe('cli-parse-failed');
      expect(result.retryAfter).toBeUndefined();
    }
    expect(h.cliReader).toHaveBeenCalledTimes(1);
  });

  it('reports each stored probe retry instant and honors it even on refresh', async () => {
    const h = harness();
    h.cliReader.mockResolvedValue({
      status: 'service-unavailable',
      statusReason: 'cli-timeout',
      windowSetEstablished: false,
      windows: [],
    });
    let until = T0;
    let attempts = 0;
    for (const delay of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
      until += delay;
      const failed = await h.service.getOwnerSnapshot(storedB);
      expect(failed).toMatchObject({
        statusReason: 'cli-timeout',
        retryAfter: until,
      });
      h.advance(delay - 1);
      const memo = await h.service.getOwnerSnapshot(storedB, { refresh: true });
      expect(memo).toMatchObject({
        statusReason: 'cli-timeout',
        retryAfter: until,
      });
      expect(h.cliReader).toHaveBeenCalledTimes(++attempts);
      h.advance(1);
    }
  });

  it('never schedules an unverified stored account or substitutes session A', async () => {
    const h = harness();
    await h.service.getOwnerSnapshot(claudeTarget());
    h.cliReader.mockResolvedValue({
      status: 'service-unavailable',
      statusReason: 'account-unverified',
      sourceInvalid: true,
      windowSetEstablished: false,
      windows: [],
    });
    for (const refresh of [false, true]) {
      const result = await h.service.getOwnerSnapshot(storedB, { refresh });
      expect(result).toMatchObject({
        owner: storedB.ownerRef,
        statusReason: 'account-unverified',
        windows: [],
      });
      expect(result.retryAfter).toBeUndefined();
    }
    expect(h.cliReader).toHaveBeenCalledTimes(1);
  });

  it('recovers stored B independently of session A after a thrown probe failure', async () => {
    const h = harness();
    const a = await h.service.getOwnerSnapshot(claudeTarget());
    h.cliReader
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        ...mapClaudePlanUsage(
          claudeUsage(17),
          T0 + 30_000,
          h.logger as unknown as Logger,
        ),
        source: 'provider-cli',
      });
    await expect(h.service.getOwnerSnapshot(storedB)).resolves.toMatchObject({
      owner: storedB.ownerRef,
      windows: [],
      retryAfter: T0 + 30_000,
    });
    h.advance(30_000);
    const recovered = await h.service.getOwnerSnapshot(storedB);
    expect(recovered.owner).toEqual(storedB.ownerRef);
    expect(recovered.windows[0]?.used).toEqual({
      kind: 'percent',
      percent: 17,
    });
    expect(recovered.retryAfter).toBeUndefined();
    expect(
      (await h.service.getOwnerSnapshot(claudeTarget())).windows[0]?.used,
    ).toEqual(a.windows[0]?.used);
  });

  it('keeps the CLI probe failure of a stored-directory target, also during the cooldown', async () => {
    const h = harness();
    const target: PlanOwnerTarget = {
      providerId: 'anthropic',
      ownerRef: CLAUDE_A,
      claudeUsageDir: {
        kind: 'stored-profile-usage',
        profileId: 'fixture',
        canonicalConfigDir: '/fixture/stored',
      },
    };
    const first = await h.service.getOwnerSnapshot(target);
    const cooled = await h.service.getOwnerSnapshot(target);
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    expect(h.readPlanUsage).not.toHaveBeenCalled();
    for (const snapshot of [first, cooled]) {
      expect(snapshot.status).toBe('no-usage-source');
      expect(snapshot.unavailableReason).not.toBe('no-open-session');
    }
    h.advance(30_000);
    h.cliReader.mockRejectedValueOnce(new Error('network'));
    const thrown = await h.service.getOwnerSnapshot(target, { refresh: true });
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    expect(thrown.status).toBe('service-unavailable');
    expect(thrown.unavailableReason).not.toBe('no-open-session');
  });
  it('keeps a separate CLI probe cooldown for a stored directory of the same account', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    // The default account's CLI probe read fails and cools down this owner key.
    await h.service.getOwnerSnapshot(claudeTarget());
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(17),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const stored = await h.service.getOwnerSnapshot({
      providerId: 'anthropic',
      ownerRef: CLAUDE_A,
      claudeUsageDir: {
        kind: 'stored-profile-usage',
        profileId: 'fixture',
        canonicalConfigDir: '/fixture/stored',
      },
    });
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    expect(stored.status).toBe('available');
  });
  it('keeps a separate CLI probe cooldown for each named route of the same owner', async () => {
    const h = harness();
    const { sessionHandle: _noSession, ...sessionless } = claudeTarget();
    const route = (profileId: string) =>
      ({
        ...sessionless,
        claudeRoute: {
          kind: 'named',
          profileId,
        } as PlanOwnerTarget['claudeRoute'],
      }) as PlanOwnerTarget;
    h.cliReader.mockResolvedValueOnce({
      status: 'service-unavailable',
      statusReason: 'cli-unavailable',
      windowSetEstablished: false,
      windows: [],
    });
    await h.service.getOwnerSnapshot(route('profile-a'));
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(17),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const other = await h.service.getOwnerSnapshot(route('profile-b'));
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    expect(other.status).toBe('available');
  });
  it('does not answer a stored-directory target from the owner cache of another source', async () => {
    const h = harness();
    // The ambient session caches a reading for this owner.
    const ambient = await h.service.getOwnerSnapshot(claudeTarget());
    expect(ambient.status).toBe('available');
    h.cliReader.mockResolvedValue({
      status: 'service-unavailable',
      statusReason: 'account-unverified',
      sourceInvalid: true,
      windowSetEstablished: false,
      windows: [],
    });
    const target: PlanOwnerTarget = {
      providerId: 'anthropic',
      ownerRef: CLAUDE_A,
      claudeUsageDir: {
        kind: 'stored-profile-usage',
        profileId: 'fixture',
        canonicalConfigDir: '/fixture/stored',
      },
    };
    const stored = await h.service.getOwnerSnapshot(target);
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    expect(stored.status).not.toBe('available');
  });
  it('serves a proven stored-directory reading from its own source cache until refresh', async () => {
    const h = harness();
    h.cliReader.mockResolvedValue({
      ...mapClaudePlanUsage(
        claudeUsage(17),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const target: PlanOwnerTarget = {
      providerId: 'anthropic',
      ownerRef: CLAUDE_A,
      claudeUsageDir: {
        kind: 'stored-profile-usage',
        profileId: 'fixture',
        canonicalConfigDir: '/fixture/stored',
      },
    };
    expect((await h.service.getOwnerSnapshot(target)).status).toBe('available');
    expect((await h.service.getOwnerSnapshot(target)).status).toBe('available');
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    await h.service.getOwnerSnapshot(target, { refresh: true });
    expect(h.cliReader).toHaveBeenCalledTimes(2);
  });
  it('does not serve a proven stored-directory reading after a failed refresh', async () => {
    const h = harness();
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(17),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const target: PlanOwnerTarget = {
      providerId: 'anthropic',
      ownerRef: CLAUDE_A,
      claudeUsageDir: {
        kind: 'stored-profile-usage',
        profileId: 'fixture',
        canonicalConfigDir: '/fixture/stored',
      },
    };
    expect((await h.service.getOwnerSnapshot(target)).status).toBe('available');
    h.cliReader.mockRejectedValueOnce(new Error('network'));
    // The failed refresh shows the old reading as stale; a later snapshot never reports it as fresh.
    expect(
      (await h.service.getOwnerSnapshot(target, { refresh: true })).status,
    ).toBe('stale');
    expect((await h.service.getOwnerSnapshot(target)).status).not.toBe(
      'available',
    );
    expect(h.cliReader).toHaveBeenCalledTimes(2);
  });
  it('doubles the failure cooldown and resets it after a successful CLI probe', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    const refresh = () =>
      h.service.getOwnerSnapshot(claudeTarget(), { refresh: true });
    await refresh();
    h.advance(30_000);
    await refresh();
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    h.advance(59_999);
    await refresh();
    expect(h.cliReader).toHaveBeenCalledTimes(2);
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(claudeUsage(), T0, h.logger as unknown as Logger),
      source: 'provider-cli',
    });
    h.advance(1);
    expect(await refresh()).toMatchObject({
      status: 'available',
      source: 'provider-cli',
    });
    await refresh();
    h.advance(30_000);
    await refresh();
    expect(h.cliReader).toHaveBeenCalledTimes(5);
  });

  it('never lets a stale, slower CLI probe clobber a newer success for the same owner', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    const older = deferred<PlanUsageReading>();
    const newer = deferred<PlanUsageReading>();
    h.cliReader
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    const target = claudeTarget();
    const first = h.service.getOwnerSnapshot(target, { refresh: true });
    const second = h.service.getOwnerSnapshot(target, {
      refresh: true,
      allowCliFallback: true,
    });

    newer.resolve({
      ...mapClaudePlanUsage(
        claudeUsage(17),
        T0 + 1,
        h.logger as unknown as Logger,
      ),
      source: 'provider-cli',
    });
    await second;
    // The older flight settles last, with a failure, after the newer success already wrote.
    older.resolve({
      status: 'service-unavailable',
      statusReason: 'cli-unavailable',
      windowSetEstablished: false,
      windows: [],
    });
    await first;

    // An un-refreshed snapshot must still see the fresher success, not the stale failure.
    const snapshot = await h.service.getOwnerSnapshot(target);
    expect(snapshot).toMatchObject({
      status: 'available',
      source: 'provider-cli',
    });
    expect(h.cliReader).toHaveBeenCalledTimes(2);
  });

  it.each(['anthropic', 'claude-cli'])(
    'prefers a live session over cached CLI usage for %s',
    async (providerId) => {
      const h = harness();
      const target = { ...claudeTarget(), providerId };
      h.readPlanUsage.mockResolvedValue(null);
      h.cliReader.mockResolvedValue({
        ...mapClaudePlanUsage(claudeUsage(), T0, h.logger as unknown as Logger),
        source: 'provider-cli',
      });
      expect(await h.service.getOwnerSnapshot(target)).toMatchObject({
        source: 'provider-cli',
      });
      h.advance(29_999);
      expect(await h.service.getOwnerSnapshot(target)).toMatchObject({
        source: 'provider-cli',
      });
      expect(h.cliReader).toHaveBeenCalledTimes(1);
      h.advance(1);
      await h.service.getOwnerSnapshot(target);
      expect(h.cliReader).toHaveBeenCalledTimes(2);
      h.readPlanUsage.mockResolvedValue(claudeUsage());
      expect(await h.service.getOwnerSnapshot(target)).toMatchObject({
        source: 'session-sdk',
      });
      expect(h.cliReader).toHaveBeenCalledTimes(2);
    },
  );
  it.each(['result', 'throw'])(
    'does not cool down a CLI probe read cancelled before its %s',
    async (outcome) => {
      const h = harness();
      h.readPlanUsage.mockResolvedValue(null);
      let finish: ((reading: PlanUsageReading) => void) | undefined;
      let fail: ((error: Error) => void) | undefined;
      h.cliReader.mockImplementationOnce(
        () =>
          new Promise<PlanUsageReading>((resolve, reject) => {
            finish = resolve;
            fail = reject;
          }),
      );
      const controller = new AbortController();
      const pending = h.service.getOwnerSnapshot(claudeTarget(), {
        signal: controller.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.cliReader).toHaveBeenCalledTimes(1);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      if (outcome === 'result')
        finish?.({
          status: 'service-unavailable',
          windowSetEstablished: false,
          windows: [],
        });
      else fail?.(new Error('cancelled'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await h.service.getOwnerSnapshot(claudeTarget());
      expect(h.cliReader).toHaveBeenCalledTimes(2);
    },
  );
  it('does not cache a CLI probe account identity mismatch', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    h.cliReader.mockResolvedValue({
      status: 'service-unavailable',
      statusReason: 'account-unverified',
      windowSetEstablished: false,
      windows: [],
      sourceInvalid: true,
    });
    const first = await h.service.getOwnerSnapshot(claudeTarget());
    const second = await h.service.getOwnerSnapshot(claudeTarget());
    expect(first).toMatchObject({
      statusReason: 'account-unverified',
      windows: [],
    });
    // The cooldown skips CLI probe; the mismatched reading was not cached.
    expect(second).toMatchObject({
      unavailableReason: 'no-open-session',
      windows: [],
    });
    expect(h.cliReader).toHaveBeenCalledTimes(1);
  });
  it('drops an earlier cached owner reading after a CLI probe identity mismatch', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const cached = await h.service.getOwnerSnapshot(claudeTarget(), {
      refresh: true,
    });
    expect(cached.windows.length).toBeGreaterThan(0);
    h.cliReader.mockResolvedValueOnce({
      status: 'service-unavailable',
      statusReason: 'account-unverified',
      windowSetEstablished: false,
      windows: [],
      sourceInvalid: true,
    });
    await h.service.getOwnerSnapshot(claudeTarget(), { refresh: true });
    const liveReads = h.readPlanUsage.mock.calls.length;
    // Not a cache hit: the live source is read again and the result is not the cached reading.
    // Ledger windows from the earlier verified read stay; they are real owner observations.
    const after = await h.service.getOwnerSnapshot(claudeTarget());
    expect(h.readPlanUsage).toHaveBeenCalledTimes(liveReads + 1);
    expect(after.status).not.toBe('available');
  });
  it('uses CLI probe windows after one live no-session read and preserves live data when CLI probe fails', async () => {
    const h = harness();
    h.readPlanUsage.mockResolvedValue(null);
    const live = await h.service.getOwnerSnapshot(claudeTarget(), {
      refresh: true,
    });
    expect(live).toMatchObject({
      status: 'service-unavailable',
      unavailableReason: 'no-open-session',
    });
    expect(h.readPlanUsage).toHaveBeenCalledTimes(1);
    expect(h.cliReader).toHaveBeenCalledTimes(1);
    h.advance(30_000);
    h.cliReader.mockResolvedValueOnce({
      ...mapClaudePlanUsage(
        claudeUsage(),
        T0,
        h.logger as Partial<Logger> as Logger,
      ),
      source: 'provider-cli',
    });
    const snapshot = await h.service.getOwnerSnapshot(claudeTarget(), {
      refresh: true,
    });
    expect(snapshot).toMatchObject({
      status: 'available',
      source: 'provider-cli',
    });
    expect(snapshot.windows.map((w) => w.key)).toEqual(['five_hour']);
    expect(h.readPlanUsage).toHaveBeenCalledTimes(2);
    h.cliReader.mockRejectedValueOnce(new Error('offline'));
    const failed = await h.service.getOwnerSnapshot(claudeTarget(), {
      refresh: true,
    });
    expect(failed).toMatchObject({
      status: 'service-unavailable',
      unavailableReason: 'no-open-session',
    });
  });

  it('keeps the newer owner reading when an older flight settles last', async () => {
    const h = harness();
    const older = deferred<CodexAccountUsageResult>();
    const newer = deferred<CodexAccountUsageResult>();
    h.getAccountUsage
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    const target = codexTarget();
    const first = h.service.getOwnerSnapshot(target, { refresh: true });
    const second = h.service.getOwnerSnapshot(target, {
      refresh: true,
      allowCliFallback: true,
    });
    const positive = {
      ...codexAvailable(T0 + 1),
      buckets: [
        {
          id: 'codex',
          label: 'Codex',
          primary: {
            usedPercent: 20,
            windowDurationMins: 300,
            resetsAt: RESET_SECONDS,
          },
          credits: { balance: '12', hasCredits: true, unlimited: false },
        },
      ],
    } satisfies CodexAccountUsageResult;
    newer.resolve(positive);
    await second;
    older.resolve({
      ...codexAvailable(T0),
      buckets: [
        {
          id: 'codex',
          label: 'Codex',
          primary: {
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: RESET_SECONDS,
          },
          credits: { balance: '0', hasCredits: false, unlimited: false },
        },
      ],
    });
    await first;

    const cached = await h.service.getOwnerSnapshot(target);
    expect(h.getAccountUsage).toHaveBeenCalledTimes(2);
    expect(cached.credits).toEqual(positive.buckets[0].credits);
    expect(cached.windows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ used: { kind: 'percent', percent: 20 } }),
      ]),
    );
  });

  it('carries Codex credits and optional allowance fields into the owner snapshot', async () => {
    const h = harness();
    h.getAccountUsage.mockResolvedValue({
      ...codexAvailable(T0),
      buckets: [
        {
          id: 'codex',
          label: 'Codex',
          credits: { balance: '12', hasCredits: true, unlimited: false },
          individualLimit: {
            limit: '100',
            used: '10',
            remainingPercent: 90,
            resetsAt: T0 + 60_000,
          },
        },
      ],
      resetCreditsAvailable: true,
      upsellAvailable: true,
    });
    const snapshot = await h.service.getOwnerSnapshot(codexTarget(), {
      refresh: true,
    });
    expect(snapshot.credits).toEqual({
      balance: '12',
      hasCredits: true,
      unlimited: false,
    });
    expect(snapshot.allowances).toHaveLength(1);
    expect(snapshot.individualAllowance?.remainingPercent).toBe(90);
    expect(snapshot.resetCreditsAvailable).toBe(true);
    expect(snapshot.upsellAvailable).toBe(true);
  });
  describe('dispatch and merge', () => {
    it('reads Claude through the probe for the target session and records the windows in the ledger', async () => {
      const h = harness();

      const snapshot = await h.service.getOwnerSnapshot(claudeTarget('s-9'));

      expect(h.readPlanUsage).toHaveBeenCalledWith('s-9');
      expect(snapshot).toMatchObject({
        owner: CLAUDE_A,
        status: 'available',
        fetchedAt: T0,
        windowSetEstablished: true,
        account: { planType: 'max' },
        ownerEvidence: [],
      });
      expect(snapshot.staleSince).toBeUndefined();
      expect(snapshot).toMatchObject({ source: 'session-sdk', readAt: T0 });
      expect(snapshot.windows).toHaveLength(1);
      expect(snapshot.windows[0]).toMatchObject({
        key: 'five_hour',
        used: { kind: 'percent', percent: 42 },
        usedSource: 'provider-api',
      });
      expect(h.ledger.snapshotFor(CLAUDE_A.key)?.windows).toHaveLength(1);
    });

    it('F27: with no open session returns event-only data under no-open-session', async () => {
      const h = harness();
      h.readPlanUsage.mockResolvedValue(null);
      h.ledger.recordWindowEvidence(CLAUDE_A, {
        key: 'weekly',
        kind: 'weekly',
        label: 'Weekly',
        used: { kind: 'percent', percent: 80 },
        usedSource: 'stream-event',
        observedAt: T0 - 1_000,
      });

      const snapshot = await h.service.getOwnerSnapshot(claudeTarget());

      expect(snapshot.status).toBe('service-unavailable');
      expect(snapshot.unavailableReason).toBe('no-open-session');
      expect(snapshot.windowSetEstablished).toBe(false);
      expect(snapshot.windows.map((w) => [w.key, w.usedSource])).toEqual([
        ['weekly', 'stream-event'],
      ]);
    });

    it('F28: an API-key Claude owner is unsupported-auth and carries no windows', async () => {
      const h = harness();
      h.readPlanUsage.mockResolvedValue({
        subscription_type: null,
        rate_limits_available: false,
        rate_limits: null,
      } as unknown as ClaudePlanUsage);
      h.ledger.recordWindowEvidence(CLAUDE_A, {
        key: 'five_hour',
        kind: 'five_hour',
        label: '5-hour',
        observedAt: T0 - 1_000,
      });

      const snapshot = await h.service.getOwnerSnapshot(claudeTarget());

      expect(snapshot.status).toBe('unsupported-auth');
      expect(snapshot.windows).toEqual([]);
      expect(snapshot.windowSetEstablished).toBe(false);
    });

    it('F29: Codex windows keep primary-first order and the existing fields (Req 2.10)', async () => {
      const h = harness();

      const snapshot = await h.service.getOwnerSnapshot(codexTarget(), {
        refresh: true,
      });

      expect(h.getAccountUsage).toHaveBeenCalledWith(
        expect.objectContaining({ refresh: true }),
      );
      expect(snapshot.status).toBe('available');
      expect(snapshot.account).toEqual({ planType: 'plus' });
      expect(snapshot.activity).toEqual({
        lifetimeTokens: '1',
        dailyUsage: [],
      });
      expect(snapshot.windows[0]).toMatchObject({
        key: 'five_hour',
        durationMins: 300,
        resetsAt: RESET_SECONDS * 1000,
      });
    });

    it('clears denied Codex owner evidence on a newer allowed reading', async () => {
      const h = harness();
      h.getAccountUsage.mockResolvedValue({
        status: 'available',
        providerId: 'openai-codex',
        fetchedAt: T0,
        ordinaryUsageAllowed: false,
        quota: { primary: { usedPercent: 7, resetsAt: RESET_SECONDS } },
      });
      const snapshot = await h.service.getOwnerSnapshot(codexTarget(), {
        refresh: true,
      });
      expect(snapshot.windows[0].exhaustion).toBeUndefined();
      expect(snapshot.ownerEvidence).toEqual([
        { observedAt: T0, source: 'provider-api' },
      ]);
      h.getAccountUsage.mockResolvedValue({
        status: 'available',
        providerId: 'openai-codex',
        fetchedAt: T0 + 1,
        ordinaryUsageAllowed: true,
        quota: { primary: { usedPercent: 7, resetsAt: RESET_SECONDS } },
      });
      const allowed = await h.service.getOwnerSnapshot(codexTarget(), {
        refresh: true,
      });
      expect(allowed.ownerEvidence).toEqual([]);
    });

    it('clears denied Codex owner evidence when credits become usable', async () => {
      const h = harness();
      h.getAccountUsage.mockResolvedValue({
        status: 'available',
        providerId: 'openai-codex',
        fetchedAt: T0,
        ordinaryUsageAllowed: false,
        quota: { primary: { usedPercent: 7, resetsAt: RESET_SECONDS } },
      });
      const denied = await h.service.getOwnerSnapshot(codexTarget(), {
        refresh: true,
      });
      expect(denied.ownerEvidence).toEqual([
        { observedAt: T0, source: 'provider-api' },
      ]);
      h.getAccountUsage.mockResolvedValue({
        status: 'available',
        providerId: 'openai-codex',
        fetchedAt: T0 + 1,
        ordinaryUsageAllowed: false,
        buckets: [
          {
            id: 'codex',
            label: 'Codex',
            primary: { usedPercent: 7 },
            credits: { hasCredits: true, unlimited: false, balance: '5' },
          },
        ],
      });
      const credited = await h.service.getOwnerSnapshot(codexTarget(), {
        refresh: true,
      });
      expect(credited.ownerEvidence).toEqual([]);
    });

    it('keeps non-provider owner evidence when the Codex gate is open', async () => {
      const h = harness();
      const hit = { observedAt: T0 - 1, source: 'error-derived' as const };
      h.ledger.recordOwnerEvidence(CODEX_A, hit);
      h.getAccountUsage.mockResolvedValue({
        status: 'available',
        providerId: 'openai-codex',
        fetchedAt: T0,
        ordinaryUsageAllowed: true,
        quota: { primary: { usedPercent: 7 } },
      });
      const snapshot = await h.service.getOwnerSnapshot(codexTarget(), {
        refresh: true,
      });
      expect(snapshot.ownerEvidence).toEqual([hit]);
    });

    // OpenCode reads local usage through its CLI (PR #673); stub that reader
    // so these tests never spawn a real `opencode` process.
    const stubOpenCodeReader = (
      service: PlanUsageService,
      providerId: 'opencode' | 'opencode-go',
      reading: PlanUsageReading,
    ): jest.Mock => {
      const reader = jest.fn<Promise<PlanUsageReading>, [unknown]>(
        async () => reading,
      );
      (service as unknown as { readers: Record<string, unknown> }).readers[
        providerId
      ] = reader;
      if (providerId === 'opencode-go') {
        (
          service as unknown as { localReaders: Record<string, unknown> }
        ).localReaders[providerId] = jest.fn(async () => ({
          status: 'service-unavailable',
          windowSetEstablished: false,
          windows: [],
        }));
      }
      return reader;
    };

    describe('Grok account read through the real reader', () => {
      function grokAccountWithOutput(output: { status: string }) {
        const h = harness();
        const ownerRef = quotaOwnerRefFromKey(
          accountOwnerKey('grok', 'account'),
        );
        const run = {
          pid: 1,
          result: Promise.resolve(JSON.stringify(output)),
          closed: Promise.resolve(),
          exited: () => true,
          kill: () => undefined,
        };
        const logger = createMockLogger() as unknown as Logger;
        const reader = grokPlanUsageReader.createGrokPlanUsageReader(
          logger,
          () => T0,
          {
            runner: () => run,
            treeKill: async () => undefined,
            resolveExecutable: () => '/usr/bin/grok',
            tempDir: {
              create: () => '/tmp/grok-signed-out',
              remove: async () => undefined,
            },
          },
        );
        const readers = h.service as unknown as {
          readers: Record<string, jest.Mock>;
        };
        readers.readers.grok = jest.fn(reader);
        return h.service.getOwnerSnapshot({ providerId: 'grok', ownerRef });
      }

      it('shows a signed-out Grok account as no usage source, with the sign-in reason', async () => {
        const snapshot = await grokAccountWithOutput({
          status: 'login-required',
        });

        expect(snapshot).toMatchObject({
          status: 'no-usage-source',
          statusReason: 'cli-not-signed-in',
        });
      });

      it('keeps a failed Grok read as service-unavailable', async () => {
        const snapshot = await grokAccountWithOutput({
          status: 'rate-limited',
        });

        expect(snapshot).toMatchObject({
          status: 'service-unavailable',
          statusReason: 'cli-exit-error',
        });
      });
    });

    it.each(['opencode-go', 'grok'] as const)(
      '%s combines account windows and local usage when either source fails',
      async (providerId) => {
        const h = harness();
        const ownerRef = quotaOwnerRefFromKey(
          providerId === 'grok'
            ? accountOwnerKey('grok', 'account')
            : credentialOwnerKey(providerId, 'test-key'),
        );
        const readers = h.service as unknown as {
          readers: Record<string, jest.Mock>;
          localReaders: Record<string, jest.Mock>;
        };
        const window = {
          key: 'weekly',
          kind: 'weekly' as const,
          label: 'Weekly',
          used: { kind: 'percent' as const, percent: 30 },
          usedSource: 'provider-api' as const,
          observedAt: T0,
        };
        const usage = {
          kind: 'local-usage' as const,
          label: 'Local usage',
          tokens: 12,
          estimatedCostUsd: 1,
          observedAt: T0,
          source: 'local-cli' as const,
        };
        readers.readers[providerId] = jest.fn(async () => ({
          status: 'available',
          fetchedAt: T0,
          windowSetEstablished: true,
          windows: [window],
        }));
        readers.localReaders[providerId] = jest.fn(async () => ({
          status: 'available',
          fetchedAt: T0,
          windowSetEstablished: false,
          windows: [],
          localUsage: usage,
        }));
        const target = {
          providerId,
          ownerRef,
          ...(providerId === 'grok' ? { cliSessionId: 'session1' } : {}),
        };
        const both = await h.service.getOwnerSnapshot(target);
        expect(both.windows).toHaveLength(1);
        expect(both.localUsage).toEqual(usage);

        readers.localReaders[providerId].mockRejectedValueOnce(
          new Error('local failed'),
        );
        const accountOnly = await h.service.getOwnerSnapshot(target, {
          refresh: true,
        });
        expect(accountOnly.windows).toHaveLength(1);
        expect(accountOnly.localUsage).toBeUndefined();

        readers.readers[providerId].mockRejectedValueOnce(
          new Error('account failed'),
        );
        const localOnly = await h.service.getOwnerSnapshot(target, {
          refresh: true,
        });
        expect(localOnly.status).toBe('stale');
        expect(localOnly.windows).toHaveLength(1);
        expect(localOnly.localUsage).toEqual(usage);
      },
    );

    it.each(['opencode-go', 'grok'] as const)(
      '%s retains an account error with local usage',
      async (providerId) => {
        const h = harness();
        const ownerRef = quotaOwnerRefFromKey(
          cliStoreOwnerKey(providerId, '/cli'),
        );
        const readers = h.service as unknown as {
          readers: Record<string, jest.Mock>;
          localReaders: Record<string, jest.Mock>;
        };
        readers.readers[providerId] = jest.fn(async () => ({
          status: 'unsupported-auth',
          windowSetEstablished: false,
          windows: [],
        }));
        readers.localReaders[providerId] = jest.fn(async () => ({
          status: 'available',
          windowSetEstablished: false,
          windows: [],
          localUsage: {
            kind: 'local-usage',
            label: 'Usage',
            tokens: 1,
            estimatedCostUsd: 0,
            observedAt: T0,
            source: 'local-cli',
          },
        }));
        const snapshot = await h.service.getOwnerSnapshot({
          providerId,
          ownerRef,
          cliSessionId: 'session1',
        });
        expect(snapshot.status).toBe('unsupported-auth');
        expect(snapshot.localUsage?.tokens).toBe(1);
      },
    );

    it.each(['opencode-go', 'grok'] as const)(
      '%s keeps local usage with no plan',
      async (providerId) => {
        const h = harness();
        const ownerRef = quotaOwnerRefFromKey(
          credentialOwnerKey(providerId, 'key'),
        );
        const readers = h.service as unknown as {
          readers: Record<string, jest.Mock>;
          localReaders: Record<string, jest.Mock>;
        };
        readers.readers[providerId] = jest.fn(async () => ({
          status: 'no-usage-source',
          windowSetEstablished: false,
          windows: [],
        }));
        readers.localReaders[providerId] = jest.fn(async () => ({
          status: 'available',
          windowSetEstablished: false,
          windows: [],
          localUsage: {
            kind: 'local-usage',
            label: 'Usage',
            tokens: 1,
            estimatedCostUsd: 0,
            observedAt: T0,
            source: 'local-cli',
          },
        }));
        const snapshot = await h.service.getOwnerSnapshot({
          providerId,
          ownerRef,
          cliSessionId: 'session1',
        });
        expect(snapshot.status).toBe(
          providerId === 'grok' ? 'available' : 'no-usage-source',
        );
        expect(snapshot.localUsage?.tokens).toBe(1);
        if (providerId === 'grok')
          expect(readers.readers.grok).not.toHaveBeenCalled();
      },
    );

    it('API-key Grok keeps local CLI usage and says it has no subscription quota', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(credentialOwnerKey('grok', 'key'));
      const readers = h.service as unknown as {
        localReaders: Record<string, jest.Mock>;
      };
      readers.localReaders['grok'] = jest.fn(async () => ({
        status: 'available',
        windowSetEstablished: false,
        windows: [],
        localUsage: {
          kind: 'local-usage',
          label: 'Session usage: tokens & cost',
          tokens: 42,
          estimatedCostUsd: 0.5,
          observedAt: T0,
          source: 'local-cli',
        },
      }));
      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'grok',
        ownerRef,
        cliSessionId: 'session1',
      });
      expect(snapshot.windows).toEqual([]);
      expect(snapshot.statusReason).toBe('api-key-no-subscription-quota');
      expect(snapshot.localUsage).toMatchObject({
        tokens: 42,
        estimatedCostUsd: 0.5,
      });
    });

    it('returns no account quota for a Grok CLI login without blocking session usage', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const target = { providerId: 'grok', ownerRef };
      const localUsage = {
        kind: 'local-usage',
        label: 'Session usage: tokens & cost',
        tokens: 42,
        estimatedCostUsd: 0.5,
        observedAt: T0,
        source: 'local-cli',
      };
      const localReader = jest.fn(async () => ({
        status: 'available',
        windowSetEstablished: false,
        windows: [],
        localUsage,
      }));
      const weekly = {
        key: 'weekly',
        kind: 'weekly',
        label: 'Weekly',
        durationMins: 10_080,
        used: { kind: 'percent', percent: 67.1 },
        usedSource: 'provider-api',
        usedObservedAt: T0,
        observedAt: T0,
      };
      const accountReader = jest.fn(async () => ({
        status: 'available',
        fetchedAt: T0,
        windowSetEstablished: true,
        windows: [weekly],
      }));
      const services = h.service as unknown as {
        localReaders: Record<string, jest.Mock>;
        readers: Record<string, jest.Mock>;
      };
      services.localReaders.grok = localReader;
      services.readers.grok = accountReader;

      // The account plan limit comes from `grok usage --json`; the session
      // totals stay local and need a Ptah-started session.
      await expect(h.service.getOwnerSnapshot(target)).resolves.toMatchObject({
        owner: ownerRef,
        status: 'available',
        windows: [expect.objectContaining({ key: 'weekly' })],
      });
      expect(accountReader).toHaveBeenCalled();
      expect(localReader).not.toHaveBeenCalled();
      await expect(
        h.service.getOwnerSnapshot({ ...target, cliSessionId: 'session1' }),
      ).resolves.toMatchObject({
        owner: ownerRef,
        windows: [expect.objectContaining({ key: 'weekly' })],
        localUsage,
      });
    });

    it('keeps two Grok lanes of one store on their own session totals', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const target = { providerId: 'grok', ownerRef };
      const readers = h.service as unknown as {
        readers: Record<string, jest.Mock>;
        localReaders: Record<string, jest.Mock>;
      };
      readers.readers.grok = jest.fn(async () => ({
        status: 'no-usage-source',
        windowSetEstablished: false,
        windows: [],
      }));
      readers.localReaders.grok = jest.fn(
        async (request: { target: PlanOwnerTarget }) => ({
          status: 'available',
          windowSetEstablished: false,
          windows: [],
          localUsage: {
            kind: 'local-usage',
            label: 'Session usage',
            observedAt: T0,
            source: 'local-cli',
            tokens: request.target.cliSessionId === 'session1' ? 100 : 200,
            estimatedCostUsd:
              request.target.cliSessionId === 'session1' ? 1 : 2,
          },
        }),
      );
      // Both reads fall inside the cache lifetime: the second must still read
      // its own session instead of answering from the first session's entry.
      const first = await h.service.getOwnerSnapshot({
        ...target,
        cliSessionId: 'session1',
      });
      const second = await h.service.getOwnerSnapshot({
        ...target,
        cliSessionId: 'session2',
      });
      expect(first.localUsage).toMatchObject({
        tokens: 100,
        estimatedCostUsd: 1,
      });
      expect(second.localUsage).toMatchObject({
        tokens: 200,
        estimatedCostUsd: 2,
      });
      expect(readers.localReaders.grok).toHaveBeenCalledTimes(2);
    });

    it('answers a repeated Grok session read from that session cache entry', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const target = { providerId: 'grok', ownerRef, cliSessionId: 'session1' };
      const readers = h.service as unknown as {
        readers: Record<string, jest.Mock>;
        localReaders: Record<string, jest.Mock>;
      };
      readers.readers.grok = jest.fn(async () => ({
        status: 'no-usage-source',
        windowSetEstablished: false,
        windows: [],
      }));
      readers.localReaders.grok = jest.fn(async () => ({
        status: 'available',
        windowSetEstablished: false,
        windows: [],
        localUsage: {
          kind: 'local-usage',
          label: 'Session usage',
          observedAt: T0,
          source: 'local-cli',
          tokens: 7,
          estimatedCostUsd: 0.07,
        },
      }));
      await h.service.getOwnerSnapshot(target);
      const repeat = await h.service.getOwnerSnapshot(target);
      expect(repeat.localUsage).toMatchObject({ tokens: 7 });
      expect(readers.localReaders.grok).toHaveBeenCalledTimes(1);
      // The same owner without a session owns a separate entry, so the cached
      // session reading never answers it: the account read runs its own.
      const account = await h.service.getOwnerSnapshot({
        providerId: 'grok',
        ownerRef,
      });
      expect(account.localUsage).toBeUndefined();
      expect(readers.readers.grok).toHaveBeenCalledTimes(2);
      expect(readers.localReaders.grok).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['lane first', true],
      ['account first', false],
    ])(
      'keeps a Grok session named "account" apart from an account read (%s)',
      async (_order, laneFirst) => {
        const h = harness();
        const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
        const target = { providerId: 'grok', ownerRef };
        const readers = h.service as unknown as {
          readers: Record<string, jest.Mock>;
          localReaders: Record<string, jest.Mock>;
        };
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        readers.readers.grok = jest.fn(async () => {
          await gate;
          return {
            status: 'no-usage-source',
            windowSetEstablished: false,
            windows: [],
          };
        });
        readers.localReaders.grok = jest.fn(async () => {
          await gate;
          return {
            status: 'available',
            windowSetEstablished: false,
            windows: [],
            localUsage: {
              kind: 'local-usage',
              label: 'Session usage',
              observedAt: T0,
              source: 'local-cli',
              tokens: 42,
              estimatedCostUsd: 0.5,
            },
          };
        });
        // A CLI session may carry any id, including the word the account scope
        // would use. Neither order may let the two share a flight.
        const start = () => ({
          lane: h.service.getOwnerSnapshot({
            ...target,
            cliSessionId: 'account',
          }),
          account: h.service.getOwnerSnapshot(target),
        });
        const startReversed = () => {
          const account = h.service.getOwnerSnapshot(target);
          return {
            account,
            lane: h.service.getOwnerSnapshot({
              ...target,
              cliSessionId: 'account',
            }),
          };
        };
        const { lane, account } = laneFirst ? start() : startReversed();
        release();
        expect((await lane).localUsage).toMatchObject({ tokens: 42 });
        expect((await account).localUsage).toBeUndefined();
      },
    );

    it('keeps an account-only Grok read out of a lane flight', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const target = { providerId: 'grok', ownerRef };
      const readers = h.service as unknown as {
        readers: Record<string, jest.Mock>;
        localReaders: Record<string, jest.Mock>;
      };
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      readers.readers.grok = jest.fn(async () => {
        await gate;
        return {
          status: 'no-usage-source',
          windowSetEstablished: false,
          windows: [],
        };
      });
      readers.localReaders.grok = jest.fn(async () => {
        await gate;
        return {
          status: 'available',
          windowSetEstablished: false,
          windows: [],
          localUsage: {
            kind: 'local-usage',
            label: 'Session usage',
            observedAt: T0,
            source: 'local-cli',
            tokens: 42,
            estimatedCostUsd: 0.5,
          },
        };
      });
      // The account read starts while the lane read is still pending.
      const lane = h.service.getOwnerSnapshot({
        ...target,
        cliSessionId: 'session1',
      });
      const account = h.service.getOwnerSnapshot(target);
      release();
      expect((await lane).localUsage).toMatchObject({ tokens: 42 });
      expect((await account).localUsage).toBeUndefined();
      expect(readers.localReaders.grok).toHaveBeenCalledTimes(1);
    });

    it('API-key Grok without a session still names the reason', async () => {
      const h = harness();
      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'grok',
        ownerRef: quotaOwnerRefFromKey(credentialOwnerKey('grok', 'key')),
      });
      expect(snapshot.statusReason).toBe('api-key-no-subscription-quota');
      expect(snapshot.localUsage).toBeUndefined();
    });

    it('resolves the stored OpenCode Go credential for its reader', async () => {
      const h = harness();
      const reader = jest.fn(async (_request: { credential?: PlanSecret }) => ({
        status: 'available',
        windowSetEstablished: true,
        windows: [],
      }));
      (h.service as unknown as { readers: Record<string, jest.Mock> }).readers[
        'opencode-go'
      ] = reader;
      await h.service.getOwnerSnapshot({
        providerId: 'opencode-go',
        ownerRef: OPENCODE,
        credentialRef: { kind: 'provider-key', providerId: 'opencode-go' },
      });
      expect(h.resolve).toHaveBeenCalledWith({
        kind: 'provider-key',
        providerId: 'opencode-go',
      });
      expect(reader.mock.calls[0][0].credential?.reveal()).toBe(SECRET);
    });

    it('keeps cached Grok windows stale on transient account failure without a session', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const readers = {
        readers: Reflect.get(h.service, 'readers') as Record<string, jest.Mock>,
        localReaders: Reflect.get(h.service, 'localReaders') as Record<
          string,
          jest.Mock
        >,
      };
      readers.readers.grok = jest.fn(async () => ({
        status: 'available',
        windowSetEstablished: true,
        windows: [
          {
            key: 'weekly',
            kind: 'weekly',
            label: 'Weekly',
            used: { kind: 'percent', percent: 20 },
            usedSource: 'provider-api',
            observedAt: T0,
          },
        ],
      }));
      readers.localReaders.grok = jest.fn();
      const target = { providerId: 'grok', ownerRef };
      await h.service.getOwnerSnapshot(target);
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      readers.readers.grok.mockResolvedValue({
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
      });
      const snapshot = await h.service.getOwnerSnapshot(target);
      expect(snapshot.status).toBe('stale');
      expect(snapshot.unavailableReason).toBeUndefined();
      expect(snapshot.windows).toHaveLength(1);
    });

    it('keeps Grok account windows and explains absent local session usage', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const window = {
        key: 'weekly',
        kind: 'weekly' as const,
        label: 'Weekly',
        used: { kind: 'percent' as const, percent: 20 },
        usedSource: 'provider-api' as const,
        observedAt: T0,
      };
      const readers = {
        readers: Reflect.get(h.service, 'readers') as Record<string, jest.Mock>,
        localReaders: Reflect.get(h.service, 'localReaders') as Record<
          string,
          jest.Mock
        >,
      };
      readers.readers.grok = jest.fn(async () => ({
        status: 'available',
        windowSetEstablished: true,
        windows: [window],
      }));
      readers.localReaders.grok = jest.fn();
      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'grok',
        ownerRef,
      });
      expect(snapshot.windows).toHaveLength(1);
      expect(snapshot.status).toBe('available');
      expect(snapshot.unavailableReason).toBeUndefined();
      expect(readers.readers.grok).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({ ownerRef }),
        }),
      );
      expect(readers.localReaders.grok).not.toHaveBeenCalled();
    });

    it('passes credits through and clears a held Grok subscription window after a top-up', async () => {
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const readers = {
        readers: Reflect.get(h.service, 'readers') as Record<string, jest.Mock>,
        localReaders: Reflect.get(h.service, 'localReaders') as Record<
          string,
          jest.Mock
        >,
      };
      const target = { providerId: 'grok', ownerRef };
      readers.localReaders.grok = jest.fn();
      readers.readers.grok = jest.fn(async () => ({
        status: 'available',
        windowSetEstablished: true,
        fetchedAt: T0,
        windows: [
          {
            key: 'other:subscription',
            kind: 'weekly',
            label: 'Weekly',
            used: { kind: 'percent', percent: 100 },
            usedSource: 'provider-api',
            observedAt: T0,
            resetsAt: T0 + 60_000,
            resetSource: 'provider-api',
          },
        ],
        credits: { balance: '0', hasCredits: false, unlimited: false },
      }));
      expect((await h.service.getOwnerSnapshot(target)).windows).toHaveLength(
        1,
      );
      h.advance(1);
      readers.readers.grok.mockResolvedValue({
        status: 'available',
        windowSetEstablished: true,
        fetchedAt: T0 + 1,
        source: 'provider-api',
        windows: [],
        credits: { balance: '12', hasCredits: true, unlimited: false },
      });
      const snapshot = await h.service.getOwnerSnapshot(target, {
        refresh: true,
      });
      expect(snapshot.windows).toHaveLength(0);
      expect(snapshot.credits).toEqual({
        balance: '12',
        hasCredits: true,
        unlimited: false,
      });
      expect(snapshot).toMatchObject({
        source: 'provider-api',
        readAt: T0 + 1,
      });
      expect(h.ledger.snapshotFor(ownerRef.key)?.windows ?? []).toHaveLength(0);
    });

    it('clears only older Grok balance exhaustion after a positive provider reading', async () => {
      const stored = new Map<string, unknown>();
      const storage: IStateStorage = {
        get: <T>(key: string, fallback?: T) =>
          stored.has(key) ? (stored.get(key) as T) : fallback,
        update: jest.fn(async (key: string, value: unknown) => {
          stored.set(key, value);
        }),
        keys: () => [...stored.keys()],
      };
      const h = harness(storage);
      const ownerRef = quotaOwnerRefFromKey(cliStoreOwnerKey('grok', '/cli'));
      const readers = Reflect.get(h.service, 'readers') as Record<
        string,
        jest.Mock
      >;
      readers.grok = jest.fn(async () => ({
        status: 'available',
        source: 'provider-api',
        fetchedAt: T0 + 2,
        requestedAt: T0,
        windowSetEstablished: true,
        windows: [],
        credits: { balance: '12', hasCredits: true, unlimited: false },
      }));
      h.ledger.recordOwnerEvidence(ownerRef, {
        observedAt: T0 - 1,
        source: 'error-derived',
        pattern: 'grok-balance-exhausted',
        resetsAt: T0 + 60_000,
      });
      expect(h.ledger.snapshotFor(ownerRef.key)?.ownerEvidence).toHaveLength(1);
      expect(
        JSON.stringify(stored.get(PLAN_LIMIT_LEDGER_STORAGE_KEY)),
      ).toContain('grok-balance-exhausted');
      const target = { providerId: 'grok', ownerRef };
      expect(
        (await h.service.getOwnerSnapshot(target)).ownerEvidence,
      ).toHaveLength(0);
      expect(
        JSON.stringify(stored.get(PLAN_LIMIT_LEDGER_STORAGE_KEY)),
      ).not.toContain('grok-balance-exhausted');
      expect(
        harness(storage).ledger.snapshotFor(ownerRef.key)?.ownerEvidence ?? [],
      ).toEqual([]);
      h.ledger.recordOwnerEvidence(ownerRef, {
        observedAt: T0 + 1,
        source: 'error-derived',
        pattern: 'grok-balance-exhausted',
      });
      expect(
        (await h.service.getOwnerSnapshot(target, { refresh: true }))
          .ownerEvidence,
      ).toHaveLength(1);
      expect(
        harness(storage).ledger.snapshotFor(ownerRef.key)?.ownerEvidence ?? [],
      ).toEqual([]);
      h.ledger.recordOwnerEvidence(ownerRef, {
        observedAt: T0 + 2,
        source: 'error-derived',
        pattern: 'grok-free-usage',
      });
      expect(
        (await h.service.getOwnerSnapshot(target, { refresh: true }))
          .ownerEvidence,
      ).toEqual([
        {
          observedAt: T0 + 2,
          source: 'error-derived',
          pattern: 'grok-free-usage',
        },
      ]);
    });

    it('F31: OpenCode with no local usage answers its reader status and no evidence', async () => {
      const h = harness();
      const reader = stubOpenCodeReader(h.service, 'opencode-go', {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
      });

      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'opencode-go',
        ownerRef: OPENCODE,
        credentialRef: { kind: 'provider-key', providerId: 'opencode-go' },
      });

      expect(reader).toHaveBeenCalledTimes(1);
      expect(snapshot).toEqual({
        owner: OPENCODE,
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
        ownerEvidence: [],
      });
    });

    it('F32: OpenCode with a recorded limit hit keeps that evidence (Req 2.8)', async () => {
      const h = harness();
      stubOpenCodeReader(h.service, 'opencode', {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
      });
      const owner = quotaOwnerRefFromKey(cliStoreOwnerKey('opencode', '/oc'));
      const hit = { observedAt: T0 - 60_000, source: 'error-derived' as const };
      h.ledger.recordOwnerEvidence(owner, hit);

      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'opencode',
        ownerRef: owner,
      });

      expect(snapshot.status).toBe('no-usage-source');
      expect(snapshot.ownerEvidence).toEqual([hit]);
    });

    it('keeps an exhausted ledger window and a cooldown for a no-usage-source owner', async () => {
      const h = harness();
      stubOpenCodeReader(h.service, 'opencode', {
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
      });
      const owner = quotaOwnerRefFromKey(cliStoreOwnerKey('opencode', '/oc'));
      h.ledger.recordWindowEvidence(owner, {
        key: 'five_hour',
        kind: 'five_hour',
        label: '5-hour',
        observedAt: T0 - 60_000,
        exhaustion: { observedAt: T0 - 60_000, source: 'error-derived' },
      });
      h.ledger.recordWindowEvidence(owner, {
        key: 'weekly',
        kind: 'weekly',
        label: 'Weekly',
        observedAt: T0 - 60_000,
      });
      const cooldown = { until: T0 + 60_000, observedAt: T0 - 1_000 };
      h.ledger.recordCooldown(owner, cooldown);

      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'opencode',
        ownerRef: owner,
      });

      expect(snapshot.status).toBe('no-usage-source');
      expect(snapshot.windowSetEstablished).toBe(false);
      expect(snapshot.windows.map((window) => window.key)).toEqual([
        'five_hour',
      ]);
      expect(snapshot.cooldown).toEqual(cooldown);
    });

    it('an unsupported-auth owner carries no windows even with exhaustion evidence', async () => {
      const h = harness();
      h.readPlanUsage.mockResolvedValue({
        subscription_type: null,
        rate_limits_available: false,
        rate_limits: null,
      } as unknown as ClaudePlanUsage);
      h.ledger.recordWindowEvidence(CLAUDE_A, {
        key: 'five_hour',
        kind: 'five_hour',
        label: '5-hour',
        observedAt: T0 - 1_000,
        exhaustion: { observedAt: T0 - 1_000, source: 'error-derived' },
      });

      const snapshot = await h.service.getOwnerSnapshot(claudeTarget());

      expect(snapshot.status).toBe('unsupported-auth');
      expect(snapshot.windows).toEqual([]);
    });

    it('answers provider-unsupported for a provider without a reader', async () => {
      const h = harness();
      const owner = quotaOwnerRefFromKey(credentialOwnerKey('openrouter', 'k'));

      const snapshot = await h.service.getOwnerSnapshot({
        providerId: 'openrouter',
        ownerRef: owner,
      });

      expect(snapshot.status).toBe('provider-unsupported');
      expect(snapshot.windows).toEqual([]);
    });
  });

  describe('credentials (F71)', () => {
    it('maps an unavailable credential straight to its status without calling the reader', async () => {
      const h = harness();
      h.resolve.mockResolvedValue({
        kind: 'unavailable',
        status: 'unsupported-config',
      });

      const snapshot = await h.service.getOwnerSnapshot({
        ...claudeTarget(),
        credentialRef: { kind: 'provider-key', providerId: 'anthropic' },
      });

      expect(snapshot.status).toBe('unsupported-config');
      expect(h.readPlanUsage).not.toHaveBeenCalled();
    });

    it('resolves the referenced secret per read and never puts it in the snapshot or logs', async () => {
      const h = harness();
      const ref = { kind: 'provider-key', providerId: 'anthropic' } as const;

      const snapshot = await h.service.getOwnerSnapshot({
        ...claudeTarget(),
        credentialRef: ref,
      });

      expect(h.resolve).toHaveBeenCalledWith(ref);
      expect(JSON.stringify(snapshot)).not.toContain(SECRET);
      const logs = JSON.stringify(
        Object.values(h.logger).flatMap((fn) =>
          jest.isMockFunction(fn) ? fn.mock.calls : [],
        ),
      );
      expect(logs).not.toContain(SECRET);
    });

    it('does not read Ollama Cloud with a key that belongs to another owner', async () => {
      const h = harness();
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      try {
        const snapshot = await h.service.getOwnerSnapshot({
          providerId: 'ollama-cloud',
          ownerRef: quotaOwnerRefFromKey(
            credentialOwnerKey('ollama-cloud', 'shared-sign-in-key'),
          ),
          credentialRef: { kind: 'ollama-cloud-agent-key', ptahCliId: 'pc-1' },
        });

        expect(snapshot.status).toBe('service-unavailable');
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('does not read or cache Ollama Cloud for a keyless owner whose slot gained a key', async () => {
      const h = harness();
      // Discovery named the stable missing-key owner while the slot was
      // empty. The slot has a key by the time this read runs, so the reading
      // would describe an account this owner does not name.
      const target = {
        providerId: 'ollama-cloud',
        ownerRef: quotaOwnerRefFromKey(
          unknownOwnerKey('ollama-cloud', 'provider-key:ollama-cloud'),
        ),
        credentialRef: { kind: 'provider-key', providerId: 'ollama-cloud' },
      } as const;
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      try {
        const snapshot = await h.service.getOwnerSnapshot(target);
        expect(snapshot.status).toBe('service-unavailable');
        expect(fetchSpy).not.toHaveBeenCalled();
        // Nothing of that account settles under the keyless owner, so a later
        // read of it cannot answer from a cached account reading.
        const again = await h.service.getOwnerSnapshot(target);
        expect(again.windows).toEqual([]);
        expect(again.localUsage).toBeUndefined();
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('cache and single flight', () => {
    it('FU A6: evicts the oldest owner and its failure timestamp above the owner cap', async () => {
      const h = harness();
      const oldest = codexOwner(0);
      await h.service.getOwnerSnapshot(codexTarget(oldest));
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.getAccountUsage.mockRejectedValueOnce(new Error('timeout'));
      await h.service.getOwnerSnapshot(codexTarget(oldest));

      for (let index = 1; index <= PLAN_USAGE_MAX_OWNERS; index += 1) {
        h.advance(1);
        await h.service.getOwnerSnapshot(codexTarget(codexOwner(index)));
      }

      const state = h.service as unknown as {
        cache: Map<string, unknown>;
        failingSince: Map<string, number>;
      };
      expect(state.cache.size).toBe(PLAN_USAGE_MAX_OWNERS);
      expect(state.cache.has(oldest.key)).toBe(false);
      expect(state.failingSince.has(oldest.key)).toBe(false);
    });

    it('FU A6: retains an owner with an in-flight refresh during eviction', async () => {
      const h = harness();
      for (let index = 0; index < PLAN_USAGE_MAX_OWNERS; index += 1) {
        h.advance(1);
        await h.service.getOwnerSnapshot(codexTarget(codexOwner(index)));
      }
      const protectedOwner = codexOwner(0);
      const gate = deferred<CodexAccountUsageResult>();
      h.getAccountUsage.mockReturnValueOnce(gate.promise);
      const pending = h.service.getOwnerSnapshot(codexTarget(protectedOwner), {
        refresh: true,
      });

      h.advance(1);
      await h.service.getOwnerSnapshot(
        codexTarget(codexOwner(PLAN_USAGE_MAX_OWNERS)),
      );

      const state = h.service as unknown as { cache: Map<string, unknown> };
      expect(state.cache.has(protectedOwner.key)).toBe(true);
      expect(state.cache.size).toBe(PLAN_USAGE_MAX_OWNERS);
      gate.resolve(codexAvailable(h.time()));
      await expect(pending).resolves.toMatchObject({ status: 'available' });
    });

    it('serves one owner from a 30 s cache keyed by owner key; refresh bypasses it', async () => {
      const h = harness();

      await h.service.getOwnerSnapshot(claudeTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS - 1);
      const cached = await h.service.getOwnerSnapshot(claudeTarget('s-2'));
      expect(h.readPlanUsage).toHaveBeenCalledTimes(1);
      expect(cached.status).toBe('available');
      expect(cached.readAt).toBe(T0);
      expect(cached.source).toBe('session-sdk');

      await h.service.getOwnerSnapshot(claudeTarget(), { refresh: true });
      expect(h.readPlanUsage).toHaveBeenCalledTimes(2);

      h.advance(PLAN_USAGE_CACHE_TTL_MS);
      await h.service.getOwnerSnapshot(claudeTarget());
      expect(h.readPlanUsage).toHaveBeenCalledTimes(3);
    });

    it('joins concurrent reads of the same owner into one', async () => {
      const h = harness();
      const gate = deferred<ClaudePlanUsage | null>();
      h.readPlanUsage.mockReturnValueOnce(gate.promise);

      const first = h.service.getOwnerSnapshot(claudeTarget());
      const second = h.service.getOwnerSnapshot(claudeTarget(), {
        refresh: true,
      });
      gate.resolve(claudeUsage());

      const [a, b] = await Promise.all([first, second]);
      expect(h.readPlanUsage).toHaveBeenCalledTimes(1);
      expect(a).toEqual(b);
    });

    it("one caller's abort ends only its own wait; the read continues for the others", async () => {
      const h = harness();
      const gate = deferred<CodexAccountUsageResult>();
      h.getAccountUsage.mockReturnValueOnce(gate.promise);
      const leaving = new AbortController();
      const staying = new AbortController();

      const left = h.service.getOwnerSnapshot(codexTarget(), {
        signal: leaving.signal,
      });
      const stayed = h.service.getOwnerSnapshot(codexTarget(), {
        signal: staying.signal,
      });
      leaving.abort();

      await expect(left).rejects.toMatchObject({ name: 'AbortError' });
      const readSignal = h.getAccountUsage.mock.calls[0][0]?.signal;
      expect(readSignal?.aborted).toBe(false);
      gate.resolve(codexAvailable(h.time()));
      await expect(stayed).resolves.toMatchObject({ status: 'available' });
    });

    it('cancels the read once every caller has aborted, and caches nothing from it', async () => {
      const h = harness();
      h.getAccountUsage.mockImplementationOnce(
        (options) =>
          new Promise((resolve) => {
            options?.signal?.addEventListener('abort', () =>
              resolve({
                status: 'service-unavailable',
                providerId: 'openai-codex',
              }),
            );
          }),
      );
      const controller = new AbortController();

      const pending = h.service.getOwnerSnapshot(codexTarget(), {
        signal: controller.signal,
      });
      controller.abort();
      // Arrives before the cancelled read settles: it must not join it.
      const next = h.service.getOwnerSnapshot(codexTarget());

      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(h.getAccountUsage.mock.calls[0][0]?.signal?.aborted).toBe(true);
      expect(h.getAccountUsage).toHaveBeenCalledTimes(2);
      await expect(next).resolves.toMatchObject({ status: 'available' });
      expect((await next).staleSince).toBeUndefined();
    });

    it('lets a read started by a background caller finish after its wait ends', async () => {
      const h = harness();
      const gate = deferred<CodexAccountUsageResult>();
      h.getAccountUsage.mockReturnValueOnce(gate.promise);
      const controller = new AbortController();
      const pending = h.service.getOwnerSnapshot(codexTarget(), {
        signal: controller.signal,
        background: true,
      });
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(h.getAccountUsage.mock.calls[0][0]?.signal?.aborted).toBe(false);

      gate.resolve(codexAvailable(h.time()));
      await expect(
        h.service.getOwnerSnapshot(codexTarget(), { background: true }),
      ).resolves.toMatchObject({ status: 'available' });
      expect(h.getAccountUsage).toHaveBeenCalledTimes(1);
    });

    it('serves a background caller the saved reading at once and refreshes it with one read', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget());
      h.advance(FRESHNESS_MS);
      const gate = deferred<CodexAccountUsageResult>();
      h.getAccountUsage.mockReturnValueOnce(gate.promise);

      for (let call = 0; call < 2; call += 1) {
        await expect(
          h.service.getOwnerSnapshot(codexTarget(), { background: true }),
        ).resolves.toMatchObject({ status: 'available' });
      }
      expect(h.getAccountUsage).toHaveBeenCalledTimes(2);
      gate.resolve(codexAvailable(h.time()));
      await expect(
        h.service.getOwnerSnapshot(codexTarget()),
      ).resolves.toMatchObject({ status: 'available' });
      expect(h.getAccountUsage).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['an older reading', FRESHNESS_MS + 1, { background: true }],
      ['a caller that did not ask for it', PLAN_USAGE_CACHE_TTL_MS + 1, {}],
      [
        'a refresh',
        PLAN_USAGE_CACHE_TTL_MS + 1,
        { background: true, refresh: true },
      ],
    ])('waits for a new read for %s', async (_case, age, options) => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget());
      h.advance(age);
      const gate = deferred<CodexAccountUsageResult>();
      h.getAccountUsage.mockReturnValueOnce(gate.promise);
      let settled = false;
      const pending = h.service
        .getOwnerSnapshot(codexTarget(), options)
        .then((value) => {
          settled = true;
          return value;
        });
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      gate.resolve(codexAvailable(h.time()));
      await expect(pending).resolves.toMatchObject({ status: 'available' });
    });

    it('stops serving the saved reading once a background read has failed', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.getAccountUsage.mockRejectedValue(new Error('signed out'));
      await expect(
        h.service.getOwnerSnapshot(codexTarget(), { background: true }),
      ).resolves.toMatchObject({ status: 'available' });
      await new Promise((resolve) => setImmediate(resolve));

      await expect(
        h.service.getOwnerSnapshot(codexTarget(), { background: true }),
      ).resolves.toMatchObject({ status: 'stale' });
      expect(h.getAccountUsage).toHaveBeenCalledTimes(3);
    });

    it('measures the age of a saved reading from the time the provider was read', async () => {
      const h = harness();
      h.getAccountUsage.mockResolvedValueOnce(
        codexAvailable(h.time() - FRESHNESS_MS),
      );
      await h.service.getOwnerSnapshot(codexTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.getAccountUsage.mockRejectedValueOnce(new Error('offline'));

      await expect(
        h.service.getOwnerSnapshot(codexTarget(), { background: true }),
      ).resolves.toMatchObject({ status: 'stale' });
    });

    it.each([
      ['a refresh failed', 0, true],
      [
        'the provider was read more than 15 minutes ago',
        FRESHNESS_MS + 1,
        false,
      ],
    ])(
      'does not serve a just-saved reading to a background caller when %s',
      async (_case, age, failRefresh) => {
        const h = harness();
        h.getAccountUsage.mockResolvedValueOnce(codexAvailable(h.time() - age));
        await h.service.getOwnerSnapshot(codexTarget());
        h.getAccountUsage.mockRejectedValue(new Error('signed out'));
        if (failRefresh)
          await h.service.getOwnerSnapshot(codexTarget(), { refresh: true });

        await expect(
          h.service.getOwnerSnapshot(codexTarget(), { background: true }),
        ).resolves.toMatchObject({ status: 'stale' });
      },
    );

    it.each([
      ['a saved reading', true],
      ['an empty cache', false],
    ])(
      'keeps the mark of a newer failure when an older read succeeds after it, with %s',
      async (_case, saved) => {
        const h = harness();
        if (saved) await h.service.getOwnerSnapshot(codexTarget());
        const slow = deferred<CodexAccountUsageResult>();
        h.getAccountUsage.mockReturnValueOnce(slow.promise);
        const older = h.service.getOwnerSnapshot(codexTarget(), {
          refresh: true,
        });
        h.getAccountUsage.mockRejectedValue(new Error('signed out'));
        await h.service.getOwnerSnapshot(codexTarget(), {
          refresh: true,
          allowCliFallback: true,
        });
        slow.resolve(codexAvailable(h.time()));
        await older;

        await expect(
          h.service.getOwnerSnapshot(codexTarget(), { background: true }),
        ).resolves.toMatchObject({ status: 'stale' });
        h.getAccountUsage.mockResolvedValue(codexAvailable(h.time()));
        await h.service.getOwnerSnapshot(codexTarget(), { refresh: true });
        h.getAccountUsage.mockClear();
        await expect(
          h.service.getOwnerSnapshot(codexTarget(), { background: true }),
        ).resolves.toMatchObject({ status: 'available' });
        expect(h.getAccountUsage).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['stale when a newer read failed', true, 'stale'],
      ['available when a newer read succeeded', false, 'available'],
    ])(
      'gives a background caller that joined a slow read %s',
      async (_case, fails, status) => {
        const h = harness();
        const slow = deferred<CodexAccountUsageResult>();
        h.getAccountUsage.mockReturnValueOnce(slow.promise);
        const cli = { background: true, allowCliFallback: true };
        const first = h.service.getOwnerSnapshot(codexTarget(), cli);
        const card = h.service.getOwnerSnapshot(codexTarget(), {
          allowCliFallback: true,
        });
        if (fails)
          h.getAccountUsage.mockRejectedValueOnce(new Error('signed out'));
        await h.service.getOwnerSnapshot(codexTarget(), { refresh: true });
        const joined = fails
          ? h.service.getOwnerSnapshot(codexTarget(), cli)
          : first;
        slow.resolve(codexAvailable(h.time()));

        await expect(first).resolves.toMatchObject({ status });
        await expect(joined).resolves.toMatchObject({ status });
        await expect(card).resolves.toMatchObject({ status: 'available' });
        expect(h.getAccountUsage).toHaveBeenCalledTimes(2);
      },
    );

    it('still cancels a background refresh when its caller leaves', async () => {
      const h = harness();
      h.getAccountUsage.mockReturnValueOnce(
        deferred<CodexAccountUsageResult>().promise,
      );
      const controller = new AbortController();
      const pending = h.service.getOwnerSnapshot(codexTarget(), {
        signal: controller.signal,
        background: true,
        refresh: true,
      });
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(h.getAccountUsage.mock.calls[0][0]?.signal?.aborted).toBe(true);
    });

    it('rejects at once for an already-aborted signal without reading', async () => {
      const h = harness();
      await expect(
        h.service.getOwnerSnapshot(claudeTarget(), {
          signal: AbortSignal.abort(),
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(h.readPlanUsage).not.toHaveBeenCalled();
    });

    it("one provider's failure never affects another's snapshot", async () => {
      const h = harness();
      h.getAccountUsage.mockRejectedValue(new Error('app server crashed'));

      const [codex, claude] = await Promise.all([
        h.service.getOwnerSnapshot(codexTarget()),
        h.service.getOwnerSnapshot(claudeTarget()),
      ]);

      expect(codex.status).toBe('service-unavailable');
      expect(claude.status).toBe('available');
      expect(h.logger.debug).toHaveBeenCalledWith('[PlanUsage] reader failed', {
        providerId: 'openai-codex',
        reason: 'Error',
      });
    });
  });

  describe('F30: Req 2.9 stale matrix', () => {
    it('same owner, transient failure, with a cache → stale at the original observation time', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget());
      const record = jest.spyOn(h.ledger, 'recordWindowEvidence');
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      const failedAt = h.time();
      h.getAccountUsage.mockRejectedValue(new Error('timeout'));

      const first = await h.service.getOwnerSnapshot(codexTarget());
      h.advance(5_000);
      const second = await h.service.getOwnerSnapshot(codexTarget());

      expect(first).toMatchObject({
        status: 'stale',
        fetchedAt: T0,
        staleSince: failedAt,
        account: { planType: 'plus' },
      });
      expect(second.staleSince).toBe(failedAt);
      expect(first).toMatchObject({ source: 'provider-api', readAt: T0 });
      expect(second.readAt).toBe(T0);
      expect(first.windows[0].observedAt).toBe(T0);
      expect(record).toHaveBeenCalledWith(
        CODEX_A,
        expect.objectContaining({ key: 'five_hour', observedAt: T0 }),
        { stale: true },
      );
    });

    it('a source that answers stale itself is re-served with its own original time', async () => {
      const h = harness();
      h.getAccountUsage.mockResolvedValue({
        ...codexAvailable(T0 - 90_000),
        status: 'stale',
        staleSince: T0,
      });

      const snapshot = await h.service.getOwnerSnapshot(codexTarget());

      expect(snapshot.status).toBe('stale');
      expect(snapshot.fetchedAt).toBe(T0 - 90_000);
      expect(snapshot.staleSince).toBe(T0);
      expect(snapshot.windows[0].observedAt).toBe(T0 - 90_000);
    });

    it('transient failure without a cache → service-unavailable, no windows', async () => {
      const h = harness();
      h.getAccountUsage.mockRejectedValue(new Error('timeout'));

      const snapshot = await h.service.getOwnerSnapshot(codexTarget());

      expect(snapshot.status).toBe('service-unavailable');
      expect(snapshot.windows).toEqual([]);
      expect(snapshot.readAt).toBeUndefined();
      expect(snapshot.staleSince).toBeUndefined();
    });

    it('unsupported auth after a cached read carries no windows, and a later failure is not stale', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.getAccountUsage.mockResolvedValueOnce({
        status: 'unsupported-auth',
        providerId: 'openai-codex',
      });

      const ineligible = await h.service.getOwnerSnapshot(codexTarget());
      expect(ineligible.status).toBe('unsupported-auth');
      expect(ineligible.windows).toEqual([]);

      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.getAccountUsage.mockRejectedValueOnce(new Error('timeout'));
      const failed = await h.service.getOwnerSnapshot(codexTarget());
      expect(failed.status).toBe('service-unavailable');
    });

    it('unsupported CLI version carries no cached windows', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.getAccountUsage.mockResolvedValue({
        status: 'cli-version-unsupported',
        providerId: 'openai-codex',
      });

      const snapshot = await h.service.getOwnerSnapshot(codexTarget());

      expect(snapshot.status).toBe('cli-version-unsupported');
      expect(snapshot.windows).toEqual([]);
      expect(snapshot.windowSetEstablished).toBe(false);
    });

    it('cached account A, then signed in as B: A is never served for B (Req 4.3)', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget(CODEX_A));
      h.getAccountUsage.mockRejectedValue(new Error('timeout'));

      const snapshot = await h.service.getOwnerSnapshot(codexTarget(CODEX_B));

      expect(snapshot.owner).toEqual(CODEX_B);
      expect(snapshot.status).toBe('service-unavailable');
      expect(snapshot.windows).toEqual([]);
    });

    it('cached account A, then sign-out: the signed-out owner gets no cache of A', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(codexTarget(CODEX_A));
      h.getAccountUsage.mockResolvedValue({
        status: 'unsupported-auth',
        providerId: 'openai-codex',
      });

      const snapshot = await h.service.getOwnerSnapshot(
        codexTarget(CODEX_HOME),
      );

      expect(snapshot.owner).toEqual(CODEX_HOME);
      expect(snapshot.status).toBe('unsupported-auth');
      expect(snapshot.windows).toEqual([]);
    });

    it('no open session never re-serves the cache as stale', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(claudeTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.readPlanUsage.mockResolvedValue(null);

      const snapshot = await h.service.getOwnerSnapshot(claudeTarget());

      expect(snapshot.status).toBe('service-unavailable');
      expect(snapshot.unavailableReason).toBe('no-open-session');
      expect(snapshot.staleSince).toBeUndefined();
    });

    it('a success after a stale run clears the failure start', async () => {
      const h = harness();
      await h.service.getOwnerSnapshot(claudeTarget());
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      h.readPlanUsage.mockRejectedValueOnce(new Error('timeout'));
      expect((await h.service.getOwnerSnapshot(claudeTarget())).status).toBe(
        'stale',
      );

      const recovered = await h.service.getOwnerSnapshot(claudeTarget());
      expect(recovered.status).toBe('available');
      expect(recovered.staleSince).toBeUndefined();

      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      const failedAt = h.time();
      h.readPlanUsage.mockRejectedValueOnce(new Error('timeout'));
      const again = await h.service.getOwnerSnapshot(claudeTarget());
      expect(again.staleSince).toBe(failedAt);
    });
  });
});

describe('CLI fallback service opt-in', () => {
  it('passes the list flag to the reader and retries a cached failure', async () => {
    const h = harness();
    const reader = jest.fn(async () => ({
      status: 'service-unavailable' as const,
      windowSetEstablished: false,
      windows: [],
    }));
    (
      h.service as unknown as { readers: Record<string, unknown> }
    ).readers.antigravity = reader;
    const target = {
      providerId: 'antigravity',
      ownerRef: quotaOwnerRefFromKey(antigravityCliStoreOwnerKey()),
    };
    await h.service.getOwnerSnapshot(target);
    await h.service.getOwnerSnapshot(target, { allowCliFallback: true });
    expect(reader).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ allowCliFallback: false }),
    );
    expect(reader).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ allowCliFallback: true }),
    );
  });
});

describe('Kimi reader registration', () => {
  it('removes the historical code quota when a fresh monthly table omits it', async () => {
    const h = harness();
    const ownerRef = quotaOwnerRefFromKey(
      cliStoreOwnerKey('kimi', 'monthly-synthetic'),
    );
    const target = { providerId: 'kimi', ownerRef };
    const monthly = {
      key: 'monthly',
      kind: 'monthly',
      label: 'Monthly',
      used: { kind: 'percent', percent: 60.1 },
      usedSource: 'provider-api',
      resetsAt: h.time() + 60_000,
      observedAt: h.time(),
    } as const;
    const code = {
      ...monthly,
      key: 'other:monthCode',
      kind: 'other',
      label: 'Monthly (Code)',
    } as const;
    const reading = {
      status: 'available',
      source: 'provider-cli',
      windowSetEstablished: true,
      fetchedAt: h.time(),
      windows: [monthly, code],
    } satisfies PlanUsageReading;
    const reader = jest
      .fn<ReturnType<PlanUsageReader>, Parameters<PlanUsageReader>>()
      .mockResolvedValueOnce(reading)
      .mockImplementationOnce(async () => ({
        ...reading,
        fetchedAt: h.time(),
        windows: [{ ...monthly, observedAt: h.time() }],
      }))
      .mockImplementationOnce(async () => ({
        ...reading,
        fetchedAt: h.time(),
        windows: [
          { ...monthly, observedAt: h.time() },
          {
            ...code,
            used: { kind: 'percent', percent: 80 },
            observedAt: h.time(),
          },
        ],
      }));
    (
      h.service as unknown as { readers: Record<string, PlanUsageReader> }
    ).readers.kimi = reader;

    expect(
      (await h.service.getOwnerSnapshot(target)).windows.map(({ key }) => key),
    ).toEqual(expect.arrayContaining(['monthly', 'other:monthCode']));
    h.advance(1);
    expect(
      (await h.service.getOwnerSnapshot(target, { refresh: true })).windows.map(
        ({ key }) => key,
      ),
    ).toEqual(['monthly']);
    h.ledger.recordWindowEvidence(ownerRef, code);
    expect(
      h.ledger.snapshotFor(ownerRef.key)?.windows.map(({ key }) => key),
    ).toEqual(['monthly']);

    h.advance(1);
    const fresh = await h.service.getOwnerSnapshot(target, { refresh: true });
    expect(fresh.windows.find(({ key }) => key === code.key)?.used).toEqual({
      kind: 'percent',
      percent: 80,
    });
  });

  it('dispatches kimi targets to a registered reader that refuses a foreign CLI-store owner', async () => {
    const h = harness();
    const target = {
      providerId: 'kimi',
      ownerRef: quotaOwnerRefFromKey(
        cliStoreOwnerKey('kimi', 'synthetic-not-this-machine'),
      ),
    };
    const snapshot = await h.service.getOwnerSnapshot(target);
    // The registered reader's owner guard ran (an unregistered provider reads
    // provider-unsupported); the guard answers before any process could start.
    expect(snapshot.status).toBe('service-unavailable');
    expect(snapshot.windowSetEstablished).toBe(false);
    expect(snapshot.windows).toEqual([]);
  });
});

describe('service disposal of fallback runs', () => {
  it('reaps a running child', async () => {
    const h = harness();
    let started!: () => void;
    const start = new Promise<void>((resolve) => {
      started = resolve;
    });
    const kill = jest.fn();
    let reject!: (error: Error) => void;
    const result = new Promise<string>((_, no) => {
      reject = no;
    });
    const killTree = jest.fn(async () => {
      reject(new Error('disposed'));
    });
    const child: FallbackProcess = {
      pid: 44,
      result,
      closed: Promise.resolve(),
      kill,
      killTree,
    };
    const pending = runFallbackUsage({
      sourceId: 'dispose-synthetic',
      ownerKey: '<user>',
      executable: 'fake',
      version: 'v1',
      accountFingerprint: '<account>',
      args: [],
      executor: {
        start: () => {
          started();
          return child;
        },
      },
      parse: (value) => value,
      runSignal: new AbortController().signal,
      deadline: Date.now() + 8_000,
    });
    await start;
    h.service.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(killTree).toHaveBeenCalled();
    expect(kill).toHaveBeenCalled();
    await pending;
  });

  it('ends the live Grok usage runs', async () => {
    const h = harness();
    const dispose = jest.spyOn(grokPlanUsageReader, 'disposeGrokPlanUsageRuns');
    try {
      await h.service.dispose();
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      dispose.mockRestore();
    }
  });
});

describe('Antigravity refresh invalidation', () => {
  it('settles a disabled bucket without carrying forward its previous usage or exhaustion', async () => {
    const h = harness();
    const ownerRef = quotaOwnerRefFromKey(antigravityCliStoreOwnerKey());
    const target = { providerId: 'antigravity', ownerRef };
    const window = {
      key: 'other:cli-claude-and-gpt-models-five_hour',
      kind: 'five_hour',
      label: '5 Hour',
      group: 'Claude and GPT models',
      durationMins: 300,
      usedSource: 'provider-unofficial',
    } as const;
    const observedAt = h.time();
    const resetsAt = observedAt + 60_000;
    h.ledger.recordWindowEvidence(ownerRef, {
      ...window,
      observedAt,
      usedObservedAt: observedAt,
      used: { kind: 'percent', percent: 100 },
      resetsAt,
      resetSource: 'provider-unofficial',
      exhaustion: { observedAt, resetsAt, source: 'provider-unofficial' },
    });
    h.advance(1);
    (
      h.service as unknown as { readers: Record<string, PlanUsageReader> }
    ).readers.antigravity = async () => ({
      status: 'available',
      windowSetEstablished: true,
      windows: [{ ...window, disabled: true, observedAt: h.time() }],
    });

    expect((await h.service.getOwnerSnapshot(target)).windows).toEqual([
      {
        ...window,
        disabled: true,
        observedAt: h.time(),
        modelScope: 'antigravity/claude-gpt',
      },
    ]);
  });

  it('returns the replacement snapshot to superseded callers and fences the previous login', async () => {
    resetAntigravityCliUsageForTests();
    const h = harness();
    const ownerRef = quotaOwnerRefFromKey(antigravityCliStoreOwnerKey());
    const target = { providerId: 'antigravity', ownerRef };
    const windows =
      parseAntigravityUsageTsv(ANTIGRAVITY_USAGE_FIXTURE, h.time()) ?? [];
    const available: PlanUsageReading = {
      status: 'available',
      windowSetEstablished: true,
      windows,
    };
    const earlier = deferred<PlanUsageReading>();
    const reader = jest
      .fn<ReturnType<PlanUsageReader>, Parameters<PlanUsageReader>>(
        ({ signal, refresh, onRefreshInvalidated }) =>
          readAntigravityCliUsage(signal, {
            ownerKey: ownerRef.key,
            now: h.time,
            env: process.env,
            executables: [],
            refresh,
            onRefreshInvalidated,
          }),
      )
      .mockResolvedValueOnce(available)
      .mockReturnValueOnce(earlier.promise);
    (
      h.service as unknown as { readers: Record<string, PlanUsageReader> }
    ).readers.antigravity = reader;

    expect((await h.service.getOwnerSnapshot(target)).windows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          group: 'Claude and GPT models',
          modelScope: 'antigravity/claude-gpt',
        }),
        expect.objectContaining({
          group: 'Gemini Models',
          modelScope: 'antigravity/gemini',
        }),
      ]),
    );
    h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
    const pending = h.service.getOwnerSnapshot(target);
    const caller = new AbortController();
    const cancellable = h.service.getOwnerSnapshot(target, {
      signal: caller.signal,
    });
    const cancelled = expect(cancellable).rejects.toMatchObject({
      name: 'AbortError',
    });
    const failed = {
      status: 'service-unavailable',
      statusReason: 'cli-not-found',
      windows: [],
    };
    const refresh = h.service.getOwnerSnapshot(target, { refresh: true });
    await Promise.resolve();
    caller.abort();
    await cancelled;
    expect(await refresh).toMatchObject(failed);
    expect(await pending).toEqual(await refresh);
    earlier.resolve(available);
    await Promise.resolve();
    expect(await h.service.getOwnerSnapshot(target)).toMatchObject(failed);
    expect(h.ledger.snapshotFor(ownerRef.key)?.windows ?? []).toEqual([]);
  });
});

describe('stale reading provenance', () => {
  it('normalizes Antigravity groups before recording stale windows', async () => {
    const h = harness();
    const ownerRef = quotaOwnerRefFromKey(antigravityCliStoreOwnerKey());
    const windows =
      parseAntigravityUsageTsv(ANTIGRAVITY_USAGE_FIXTURE, h.time()) ?? [];
    (
      h.service as unknown as { readers: Record<string, unknown> }
    ).readers.antigravity = async () => ({
      status: 'stale',
      windowSetEstablished: false,
      windows,
    });
    const record = jest.spyOn(h.ledger, 'recordWindowEvidence');
    await h.service.getOwnerSnapshot({ providerId: 'antigravity', ownerRef });
    expect(record).toHaveBeenCalledWith(
      ownerRef,
      expect.objectContaining({
        group: 'Gemini Models',
        modelScope: 'antigravity/gemini',
      }),
      { stale: true },
    );
  });

  it('keeps source and read time on a reader stale answer', async () => {
    const h = harness();
    (
      h.service as unknown as { readers: Record<string, unknown> }
    ).readers.antigravity = async () => ({
      status: 'stale',
      windowSetEstablished: false,
      windows: [],
      fetchedAt: T0 - 1000,
    });
    const snapshot = await h.service.getOwnerSnapshot({
      providerId: 'antigravity',
      ownerRef: quotaOwnerRefFromKey(antigravityCliStoreOwnerKey()),
    });
    expect(snapshot).toMatchObject({
      source: 'cli-command',
      readAt: T0 - 1000,
    });
  });

  it('does not cache a sign-out that occurs during an Antigravity read', async () => {
    const h = harness();
    const target = {
      providerId: 'antigravity',
      ownerRef: quotaOwnerRefFromKey(antigravityCliStoreOwnerKey()),
    };
    const marker = join(suiteEvidenceHome, '.gemini', 'google_accounts.json');
    const reader = jest.fn(async () => {
      unlinkSync(marker);
      return {
        status: 'available' as const,
        windows: [],
        windowSetEstablished: false,
      };
    });
    (
      h.service as unknown as { readers: Record<string, PlanUsageReader> }
    ).readers.antigravity = reader;
    expect((await h.service.getOwnerSnapshot(target)).statusReason).toBe(
      'cli-not-signed-in',
    );
    writeFileSync(marker, JSON.stringify({ active: 'synthetic-account' }));
    reader.mockImplementation(async () => ({
      status: 'available' as const,
      windows: [],
      windowSetEstablished: false,
    }));
    expect((await h.service.getOwnerSnapshot(target)).status).toBe('available');
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('retires cached and ledger Antigravity quota immediately when profile evidence disappears', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-retire-'));
    const profileDir = join(root, '.gemini');
    const accountFile = join(profileDir, 'google_accounts.json');
    const previousHome = process.env['HOME'];
    const previousUserProfile = process.env['USERPROFILE'];
    process.env['HOME'] = root;
    process.env['USERPROFILE'] = root;
    try {
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(
        accountFile,
        JSON.stringify({ active: 'user@example.test' }),
        'utf8',
      );

      resetAntigravityCliUsageForTests();
      const h = harness();
      const ownerRef = quotaOwnerRefFromKey(antigravityCliStoreOwnerKey());
      const target = { providerId: 'antigravity', ownerRef };
      const windows =
        parseAntigravityUsageTsv(ANTIGRAVITY_USAGE_FIXTURE, h.time()) ?? [];
      let shouldReadLive = true;
      (
        h.service as unknown as { readers: Record<string, PlanUsageReader> }
      ).readers.antigravity = jest.fn(
        async ({ signal, refresh, onRefreshInvalidated }) => {
          if (shouldReadLive) {
            shouldReadLive = false;
            return {
              status: 'available' as const,
              fetchedAt: h.time(),
              windowSetEstablished: true,
              windows: windows.map((window, index) =>
                index === 0
                  ? {
                      ...window,
                      used: { kind: 'percent' as const, percent: 100 },
                      exhaustion: {
                        observedAt: h.time(),
                        source: 'provider-unofficial' as const,
                      },
                    }
                  : window,
              ),
            };
          }
          return readAntigravityCliUsage(signal, {
            ownerKey: ownerRef.key,
            now: h.time,
            executables: [],
            refresh,
            onRefreshInvalidated,
          });
        },
      );

      const live = await h.service.getOwnerSnapshot(target);
      expect(live.status).toBe('available');
      expect(live.windows.length).toBeGreaterThan(0);

      // Account evidence disappears while the 30s cache is still fresh.
      unlinkSync(accountFile);
      h.advance(1_000);

      const retired = await h.service.getOwnerSnapshot(target);
      expect(retired).toMatchObject({
        status: 'no-usage-source',
        statusReason: 'cli-not-signed-in',
        windowSetEstablished: false,
        windows: [],
      });
      expect(retired.staleSince).toBeUndefined();
      expect(h.ledger.snapshotFor(ownerRef.key)?.windows ?? []).toEqual([]);

      writeFileSync(
        accountFile,
        JSON.stringify({ active: 'synthetic-account' }),
      );
      shouldReadLive = true;
      const signedInAgain = await h.service.getOwnerSnapshot(target);
      expect(signedInAgain.status).toBe('available');
      expect(signedInAgain.windows.length).toBeGreaterThan(0);
    } finally {
      if (previousHome === undefined) delete process.env['HOME'];
      else process.env['HOME'] = previousHome;
      if (previousUserProfile === undefined) delete process.env['USERPROFILE'];
      else process.env['USERPROFILE'] = previousUserProfile;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// Real markers keep cache and flight tests subject to the production evidence guard.
let suiteEvidenceHome: string;
let savedEvidenceHome: string | undefined;
let savedEvidenceProfile: string | undefined;
beforeEach(() => {
  savedEvidenceHome = process.env['HOME'];
  savedEvidenceProfile = process.env['USERPROFILE'];
  suiteEvidenceHome = mkdtempSync(join(tmpdir(), 'agy-service-evidence-'));
  mkdirSync(join(suiteEvidenceHome, '.gemini'));
  writeFileSync(
    join(suiteEvidenceHome, '.gemini', 'google_accounts.json'),
    JSON.stringify({ active: 'synthetic-account' }),
  );
  process.env['HOME'] = suiteEvidenceHome;
  process.env['USERPROFILE'] = suiteEvidenceHome;
});
afterEach(() => {
  if (savedEvidenceHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = savedEvidenceHome;
  if (savedEvidenceProfile === undefined) delete process.env['USERPROFILE'];
  else process.env['USERPROFILE'] = savedEvidenceProfile;
  rmSync(suiteEvidenceHome, { recursive: true, force: true });
});

describe('Antigravity retained owners and sign-out races', () => {
  it.each([false, true])(
    'rejects warm and cold retained owners after a home switch (background %s)',
    async (background) => {
      const h = harness();
      const target = {
        providerId: 'antigravity',
        ownerRef: quotaOwnerRefFromKey(antigravityCliStoreOwnerKey()),
      };
      const reader = jest
        .fn<ReturnType<PlanUsageReader>, Parameters<PlanUsageReader>>()
        .mockResolvedValue({
          status: 'available',
          windowSetEstablished: true,
          windows:
            parseAntigravityUsageTsv(ANTIGRAVITY_USAGE_FIXTURE, h.time()) ?? [],
        });
      (
        h.service as unknown as { readers: Record<string, PlanUsageReader> }
      ).readers.antigravity = reader;
      expect((await h.service.getOwnerSnapshot(target)).status).toBe(
        'available',
      );
      process.env['HOME'] = join(suiteEvidenceHome, 'other');
      process.env['USERPROFILE'] = process.env['HOME'];
      for (const service of [h.service, harness().service]) {
        expect(
          await service.getOwnerSnapshot(target, { background }),
        ).toMatchObject({
          status: 'service-unavailable',
          statusReason: 'account-unverified',
          windows: [],
        });
      }
      expect(reader).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['failure', 'success'] as const)(
    'retires concurrent reads before a late %s can recover windows',
    async (outcome) => {
      const h = harness();
      const target = {
        providerId: 'antigravity',
        ownerRef: quotaOwnerRefFromKey(antigravityCliStoreOwnerKey()),
      };
      const available: PlanUsageReading = {
        status: 'available',
        windowSetEstablished: true,
        windows:
          parseAntigravityUsageTsv(ANTIGRAVITY_USAGE_FIXTURE, h.time()) ?? [],
      };
      const deferredRead = deferred<PlanUsageReading>();
      const reader = jest
        .fn<ReturnType<PlanUsageReader>, Parameters<PlanUsageReader>>()
        .mockResolvedValueOnce(available)
        .mockReturnValueOnce(deferredRead.promise);
      (
        h.service as unknown as { readers: Record<string, PlanUsageReader> }
      ).readers.antigravity = reader;
      await h.service.getOwnerSnapshot(target);
      h.advance(PLAN_USAGE_CACHE_TTL_MS + 1);
      const pending = h.service.getOwnerSnapshot(target);
      unlinkSync(join(suiteEvidenceHome, '.gemini', 'google_accounts.json'));
      const signedOut = await h.service.getOwnerSnapshot(target);
      expect(signedOut).toMatchObject({
        status: 'no-usage-source',
        windows: [],
      });
      expect(await pending).toEqual(signedOut);
      // Signing in again must not revive the superseded generation.
      writeFileSync(
        join(suiteEvidenceHome, '.gemini', 'google_accounts.json'),
        JSON.stringify({ active: 'new-synthetic-account' }),
      );
      deferredRead.resolve(
        outcome === 'success'
          ? available
          : {
              status: 'service-unavailable',
              statusReason: 'cli-timeout',
              windows: [],
              windowSetEstablished: false,
            },
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(h.ledger.snapshotFor(target.ownerRef.key)?.windows ?? []).toEqual(
        [],
      );
      expect((await h.service.getOwnerSnapshot(target)).windows).toEqual([]);
    },
  );
});
