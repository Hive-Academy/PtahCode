import 'reflect-metadata';

import { container as rootContainer } from 'tsyringe';
import type { DependencyContainer } from 'tsyringe';

import { TOKENS } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  NullBotMemoryAccess,
  NullMemoryLister,
  NullMemoryReader,
  createAdmittedBotAccess,
  type IBotMemoryAccess,
  type IBotMemoryAdmission,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import {
  BOTS_TOKENS,
  type BotRetentionParticipant,
} from '@ptah-extension/bots';
import type { BotRecord } from '@ptah-extension/shared';
import { CRON_TOKENS } from '@ptah-extension/cron-scheduler';
import { GATEWAY_TOKENS } from '@ptah-extension/messaging-gateway';
import { SKILL_REPROPAGATION_TOKEN } from '@ptah-extension/skill-synthesis';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';

import {
  MEMORY_TOKENS,
  MemoryOwnerResolver,
  isMemoryOwnershipComplete,
  registerMemoryCuratorServices,
} from '@ptah-extension/memory-curator';
import { MemRpcHandlers } from '@ptah-extension/rpc-handlers';

import { registerThothLibraries } from './register-thoth-libraries';
import { CliSkillRepropagation } from './cli-skill-repropagation';

jest.mock('@ptah-extension/memory-curator', () => {
  const actual = jest.requireActual('@ptah-extension/memory-curator');
  return {
    ...actual,
    registerMemoryCuratorServices: jest.fn(
      actual.registerMemoryCuratorServices,
    ),
  };
});

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  };
}

function buildBaseContainer(): DependencyContainer {
  const c = rootContainer.createChildContainer();
  c.register(TOKENS.LOGGER, { useValue: makeLogger() });
  c.register(PLATFORM_TOKENS.TRACER, {
    useValue: {
      startSpan: <T>(_n: string, _o: unknown, fn: () => T): T => fn(),
    },
  });
  c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    useValue: {
      getWorkspaceFolders: jest.fn(() => []),
      getConfiguration: jest.fn(() => ({ get: jest.fn() })),
      onDidChangeWorkspaceFolders: jest.fn(() => ({ dispose: jest.fn() })),
    },
  });
  return c;
}

describe('registerThothLibraries — real Thoth registration', () => {
  let c: DependencyContainer;

  beforeEach(() => {
    c = buildBaseContainer();
    registerThothLibraries(c, c.resolve(TOKENS.LOGGER));
  });

  it('registers real MEMORY_READER resolving to a MemorySearchService (not the stub)', () => {
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_READER)).toBe(true);
    const reader = c.resolve<{
      constructor: { name: string };
      search: unknown;
    }>(MEMORY_CONTRACT_TOKENS.MEMORY_READER);
    expect(reader.constructor.name).toBe('MemorySearchService');
    expect(typeof reader.search).toBe('function');
  });

  it('registers real MEMORY_LISTER and SYMBOL_SINK tokens', () => {
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER)).toBe(true);
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.SYMBOL_SINK)).toBe(true);
  });

  it('registers cron and gateway services', () => {
    expect(c.isRegistered(CRON_TOKENS.CRON_SCHEDULER)).toBe(true);
    expect(c.isRegistered(GATEWAY_TOKENS.GATEWAY_SERVICE)).toBe(true);
    expect(c.isRegistered(CRON_TOKENS.CRON_POWER_MONITOR)).toBe(true);
    expect(c.isRegistered(GATEWAY_TOKENS.GATEWAY_TOKEN_VAULT)).toBe(true);
  });

  it('resolves GATEWAY_TOKEN_VAULT to a working vault (not just registered)', () => {
    const vault = c.resolve<{ isEncryptionAvailable: () => boolean }>(
      GATEWAY_TOKENS.GATEWAY_TOKEN_VAULT,
    );
    expect(vault.isEncryptionAvailable()).toBe(true);
  });

  it('keeps SQLite auto-checkpoint: no WAL checkpoint worker, a scheduler that does not start', () => {
    // Electron alone moves checkpoints off the main thread (fix 11).
    expect(
      c.isRegistered(PERSISTENCE_TOKENS.WAL_CHECKPOINT_WORKER_FACTORY, true),
    ).toBe(false);
    const scheduler = c.resolve<{ start(): boolean }>(
      PERSISTENCE_TOKENS.WAL_CHECKPOINT_SCHEDULER,
    );
    expect(scheduler.start()).toBe(false);
  });

  it('gives db:reset an exclusive-access pause that resolves at once', async () => {
    const access = c.resolve<{
      pauseForExclusiveAccess(): Promise<{ release(): void }>;
    }>(PERSISTENCE_TOKENS.SQLITE_EXCLUSIVE_ACCESS);
    const lease = await access.pauseForExclusiveAccess();
    expect(() => lease.release()).not.toThrow();
  });

  it('registers SKILL_REPROPAGATION_TOKEN as CliSkillRepropagation', () => {
    expect(c.isRegistered(SKILL_REPROPAGATION_TOKEN)).toBe(true);
    const repropagation = c.resolve(SKILL_REPROPAGATION_TOKEN);
    expect(repropagation).toBeInstanceOf(CliSkillRepropagation);
  });

  it('does not register the no-op MEMORY_READER stub shape', async () => {
    const reader = c.resolve<{ constructor: { name: string } }>(
      MEMORY_CONTRACT_TOKENS.MEMORY_READER,
    );
    expect(reader.constructor.name).not.toBe('Object');
    const recorder = c.resolve<{ constructor: { name: string } }>(
      MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER,
    );
    expect(recorder.constructor.name).not.toBe('Object');
  });
});

describe('registerThothLibraries — per-subsystem degradation', () => {
  it('completes container setup when one track registration throws', () => {
    const c = buildBaseContainer();
    const logger = c.resolve<import('@ptah-extension/vscode-core').Logger>(
      TOKENS.LOGGER,
    );

    const realRegister = c.register.bind(c);
    const fakeRegister = (
      token: unknown,
      provider: unknown,
      options?: unknown,
    ): DependencyContainer => {
      if (token === CRON_TOKENS.CRON_POWER_MONITOR) {
        throw new Error('forced cron failure');
      }
      return (
        realRegister as (
          a: unknown,
          b: unknown,
          c?: unknown,
        ) => DependencyContainer
      )(token, provider, options);
    };
    const spy = jest
      .spyOn(c, 'register')
      .mockImplementation(fakeRegister as typeof c.register);

    expect(() => registerThothLibraries(c, logger)).not.toThrow();
    spy.mockRestore();

    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_READER)).toBe(true);
    expect(c.isRegistered(GATEWAY_TOKENS.GATEWAY_SERVICE)).toBe(true);
    expect((logger.warn as jest.Mock).mock.calls.length).toBeGreaterThan(0);
  });
});

describe('registerThothLibraries — memory-contract fallback when Track 1 throws', () => {
  afterEach(() => {
    (registerMemoryCuratorServices as jest.Mock).mockImplementation(
      jest.requireActual('@ptah-extension/memory-curator')
        .registerMemoryCuratorServices,
    );
  });

  it('keeps MemRpcHandlers resolvable with no-op memory contracts when Track 1 throws', async () => {
    const c = buildBaseContainer();
    const logger = c.resolve<import('@ptah-extension/vscode-core').Logger>(
      TOKENS.LOGGER,
    );

    (registerMemoryCuratorServices as jest.Mock).mockImplementationOnce(() => {
      throw new Error('forced memory curator failure');
    });

    expect(() => registerThothLibraries(c, logger)).not.toThrow();

    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_READER)).toBe(true);
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER)).toBe(true);
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.SYMBOL_SINK)).toBe(true);
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER)).toBe(
      true,
    );

    const reader = c.resolve<{
      search: (q: string) => Promise<{ hits: unknown[]; bm25Only: boolean }>;
    }>(MEMORY_CONTRACT_TOKENS.MEMORY_READER);
    await expect(reader.search('anything')).resolves.toEqual({
      hits: [],
      bm25Only: true,
    });

    const lister = c.resolve<{
      listAll: () => { memories: unknown[]; total: number };
    }>(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER);
    expect(lister.listAll()).toEqual({ memories: [], total: 0 });

    const sink = c.resolve<{
      deleteSymbolsForFile: () => number;
      insertSymbols: () => Promise<void>;
    }>(MEMORY_CONTRACT_TOKENS.SYMBOL_SINK);
    expect(sink.deleteSymbolsForFile()).toBe(0);
    await expect(sink.insertSymbols()).resolves.toBeUndefined();

    const methods = new Map<string, (params: unknown) => Promise<unknown>>();
    c.registerInstance(TOKENS.RPC_HANDLER, {
      registerMethod: (
        name: string,
        handler: (params: unknown) => Promise<unknown>,
      ) => methods.set(name, handler),
    });
    c.registerInstance(MEMORY_TOKENS.MEMORY_SEARCH, {
      getObservations: () => ({
        memories: [{ id: 'mem-1' }],
        observationsBySession: {},
      }),
    });
    c.register(MemRpcHandlers, { useClass: MemRpcHandlers });
    const handlers = c.resolve(MemRpcHandlers);
    handlers.register();
    await expect(
      methods.get('mem:getObservations')?.({ ids: ['mem-1'] }),
    ).resolves.toMatchObject({ memories: [{ id: 'mem-1' }] });

    expect((logger.warn as jest.Mock).mock.calls.length).toBeGreaterThan(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        tokens: expect.arrayContaining(['MEMORY_USAGE_RECORDER']),
      }),
    );
  });
});

describe('registerThothLibraries — bot-private memory ownership', () => {
  const ROOT = '/work/w1';
  const BOT = { id: 'bot-a' } as unknown as BotRecord;

  function loggerOf(c: DependencyContainer) {
    return c.resolve<import('@ptah-extension/vscode-core').Logger>(
      TOKENS.LOGGER,
    );
  }

  /**
   * Makes `register` throw once for `failAt`, as a registrar failure part-way
   * through `registerMemoryCuratorServices` would. Later registrations of the
   * same token (the CLI fallback) go through.
   */
  function failOnceAt(c: DependencyContainer, failAt: unknown): jest.SpyInstance {
    const realRegister = c.register.bind(c) as (
      a: unknown,
      b: unknown,
      o?: unknown,
    ) => DependencyContainer;
    let failed = false;
    return jest.spyOn(c, 'register').mockImplementation(((
      token: unknown,
      provider: unknown,
      options?: unknown,
    ) => {
      if (token === failAt && !failed) {
        failed = true;
        throw new Error('injected curator failure');
      }
      return realRegister(token, provider, options);
    }) as typeof c.register);
  }

  function codeOf(fn: () => unknown): string | undefined {
    try {
      fn();
    } catch (error: unknown) {
      if (error instanceof MemoryOwnershipError) return error.code;
      throw error;
    }
    return undefined;
  }

  function admittedAccess() {
    return createAdmittedBotAccess({
      principalBotId: 'bot-a',
      partition: { kind: 'owned', ownerBotId: 'bot-a', root: ROOT },
      runRoot: ROOT,
    });
  }

  async function expectOwnedAccessRefused(
    c: DependencyContainer,
  ): Promise<void> {
    expect(isMemoryOwnershipComplete(c)).toBe(false);

    const resolver = c.resolve<IMemoryOwnerResolver>(
      MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
    );
    expect(resolver).not.toBeInstanceOf(MemoryOwnerResolver);
    expect(codeOf(() => resolver.resolveForSession('s-1', ROOT))).toBe(
      'MEMORY_UNAVAILABLE',
    );

    const admission = c.resolve<IBotMemoryAdmission>(
      MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
    );
    expect(
      codeOf(() =>
        admission.admit({
          botId: 'bot-a',
          runRoot: ROOT,
          requested: { root: ROOT },
        }),
      ),
    ).toBe('MEMORY_UNAVAILABLE');

    const access = c.resolve<IBotMemoryAccess>(
      MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
    );
    expect(access).toBe(NullBotMemoryAccess);
    await expect(access.search(admittedAccess(), 'q', 5)).rejects.toMatchObject(
      { code: 'MEMORY_UNAVAILABLE' },
    );
    await expect(
      access.upsertOwned(admittedAccess(), {} as never),
    ).rejects.toMatchObject({ code: 'MEMORY_UNAVAILABLE' });

    const participants = c.resolveAll<BotRetentionParticipant>(
      BOTS_TOKENS.RETENTION_PARTICIPANT,
    );
    expect(participants.length).toBeGreaterThan(0);
    for (const participant of participants) {
      expect(participant.ownsMemory).toBe(true);
      expect(participant.inspect(BOT).supported).toBe(false);
    }
  }

  afterEach(() => {
    jest.restoreAllMocks();
    (registerMemoryCuratorServices as jest.Mock).mockImplementation(
      jest.requireActual('@ptah-extension/memory-curator')
        .registerMemoryCuratorServices,
    );
  });

  it('full registration completes ownership and binds the real resolver', () => {
    const c = buildBaseContainer();
    registerThothLibraries(c, loggerOf(c));

    expect(isMemoryOwnershipComplete(c)).toBe(true);
    // Without the real resolver, bot transcripts would be captured as ordinary.
    expect(
      c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER),
    ).toBeInstanceOf(MemoryOwnerResolver);
    expect(
      c.resolve(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS),
    ).not.toBe(NullBotMemoryAccess);
    expect(
      c.isRegistered(BOTS_TOKENS.RETENTION_PARTICIPANT),
    ).toBe(true);
  });

  it('refuses owned access when curator registration throws after MEMORY_READER/MEMORY_LISTER are bound', async () => {
    const c = buildBaseContainer();
    const logger = loggerOf(c);
    failOnceAt(c, MEMORY_TOKENS.CORPUS_STORE);

    expect(() => registerThothLibraries(c, logger)).not.toThrow();
    jest.restoreAllMocks();

    // Ordinary reader/lister keep the fill-absent rule: the real bindings
    // made before the throw survive, unowned.
    const reader = c.resolve<{ constructor: { name: string } }>(
      MEMORY_CONTRACT_TOKENS.MEMORY_READER,
    );
    expect(reader).not.toBe(NullMemoryReader);
    expect(reader.constructor.name).toBe('MemorySearchService');
    expect(c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER)).not.toBe(
      NullMemoryLister,
    );

    await expectOwnedAccessRefused(c);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Memory ownership registration incomplete'),
    );
  });

  it('overrides owner bindings made before a throw inside owner registration', async () => {
    const c = buildBaseContainer();
    failOnceAt(c, BOTS_TOKENS.RETENTION_PARTICIPANT);

    expect(() => registerThothLibraries(c, loggerOf(c))).not.toThrow();
    jest.restoreAllMocks();

    await expectOwnedAccessRefused(c);
  });

  it('refuses owned access when curator registration fails before anything binds', async () => {
    const c = buildBaseContainer();
    (registerMemoryCuratorServices as jest.Mock).mockImplementationOnce(() => {
      throw new Error('forced memory curator failure');
    });

    expect(() => registerThothLibraries(c, loggerOf(c))).not.toThrow();

    expect(c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_READER)).toBe(
      NullMemoryReader,
    );
    await expectOwnedAccessRefused(c);
  });
});
