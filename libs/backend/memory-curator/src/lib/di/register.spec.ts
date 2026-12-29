/**
 * DI reach for memory retention (TASK_2026_440, reachability item 3).
 *
 * Both hosts call `registerPersistenceSqliteServices` and then
 * `registerMemoryCuratorServices` (Electron `phase-2-libraries.ts`, CLI
 * `register-thoth-libraries.ts`). This spec runs that same pair in a child
 * container and proves the retention tokens are registered AND that the graph
 * resolves into a working singleton against a real SQLite file — a registered
 * token whose dependencies do not resolve would only fail at the first cron
 * tick in production.
 *
 * It also proves the curator's optional `MEMORY_SEARCH` injection reaches a
 * real pass (TASK_2026_563 M3): removing the injection or the collector call
 * fails the tier-2 case.
 *
 * The SQLite connection is a real temp-file database (better-sqlite3 or
 * `node:sqlite`); the spec FAILS, never skips, when neither binding loads.
 */
import 'reflect-metadata';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  container,
  type DependencyContainer,
  type InjectionToken,
} from 'tsyringe';
import { NoopTracer, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  PERSISTENCE_TOKENS,
  registerPersistenceSqliteServices,
  type IEmbedder,
} from '@ptah-extension/persistence-sqlite';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  NullBotMemoryAccess,
  createAdmittedBotAccess,
  type IBotMemoryAccess,
  type IBotMemoryAdmission,
  type IBotSessionAssociation,
  type IMemoryOwnerLiveness,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import {
  BOTS_TOKENS,
  type BotRetentionParticipant,
} from '@ptah-extension/bots';
import type { BotRecord } from '@ptah-extension/shared';
import { MEMORY_TOKENS } from './tokens';
import { registerMemoryCuratorServices } from './register';
import {
  isMemoryOwnershipComplete,
  registerUnavailableMemoryOwnership,
} from './register-memory-ownership';
import { MemoryOwnerLiveness } from '../memory-owner-liveness';
import type { MemoryOwnershipGate } from '../memory-owner-liveness';
import { SqliteBotSessionProvenance } from '../sqlite-bot-session-provenance';
import { MemoryOwnerResolver } from '../memory-owner-resolver';
import { BotMemoryAccess } from '../bot-memory-access';
import { BotMemoryAdmission } from '../bot-memory-admission';
import { MemoryBotRetentionParticipant } from '../retention/memory-bot-retention.participant';
import { UnavailableMemoryRetentionParticipant } from '../retention/unavailable-memory-retention.participant';
import { MemoryCuratorService } from '../memory-curator.service';
import type { MemorySearchService } from '../memory-search.service';
import type { ICuratorLLM } from '../curator-llm/curator-llm.interface';
import { MemoryRetentionService } from '../retention/memory-retention.service';
import { ObservationRetentionStore } from '../retention/observation-retention.store';
import { MemoryLifecycleStore } from '../retention/memory-lifecycle.store';
import { MemoryLifecycleService } from '../retention/memory-lifecycle.service';
import { MEMORY_RETENTION_LIMITS } from '../retention/memory-retention-config';
import { FIXTURE_BOT_A } from '../testing/memory-ownership.fixture';
import {
  migrationSql,
  openRetentionTestDb,
  removeRetentionTempDirs,
  seedMemory,
  seedObservations,
  type RetentionTestDb,
} from '../retention/retention-sqlite.test-support';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

describe('registerMemoryCuratorServices — memory retention reach', () => {
  let t: RetentionTestDb;

  beforeEach(() => {
    t = openRetentionTestDb({ memorySchema: true, vec: true });
  });
  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  function buildContainer(prepare?: (child: DependencyContainer) => void) {
    const child = container.createChildContainer();
    const logger = makeLogger();
    child.register(TOKENS.LOGGER, { useValue: logger });
    child.register(PERSISTENCE_TOKENS.SQLITE_DB_PATH, {
      // Never opened: the real connection below replaces it.
      useValue: path.join(os.tmpdir(), 'ptah-register-spec-never-opened.db'),
    });
    child.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: {
        getConfiguration: (_s: string, _k: string, def?: unknown) => def,
      } as unknown as IWorkspaceProvider,
    });
    child.register(PLATFORM_TOKENS.TRACER, {
      useValue: new NoopTracer(),
    });
    registerPersistenceSqliteServices(child, logger);
    // The host opens the registered connection; here a real temp-file database
    // stands in for it so the resolved graph talks to actual SQLite.
    child.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      useValue: t.connection,
    });
    child.register(PERSISTENCE_TOKENS.VEC_STATUS, {
      useValue: { available: true },
    });
    prepare?.(child);
    registerMemoryCuratorServices(child, logger);
    return child;
  }

  it('registers the retention service, its store and its limits', () => {
    const child = buildContainer();
    expect(
      child.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER),
    ).toBe(true);
    expect(child.isRegistered(Symbol.for('PtahMemoryUsageRecorder'))).toBe(
      true,
    );
    const memoryStore = child.resolve(MEMORY_TOKENS.MEMORY_STORE);
    expect(child.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER)).toBe(
      memoryStore,
    );
    expect(child.resolve(Symbol.for('PtahMemoryUsageRecorder'))).toBe(
      memoryStore,
    );
    expect(child.isRegistered(Symbol.for('PtahMemorySalienceScorer'))).toBe(
      false,
    );
    expect(
      child.isRegistered(Symbol.for(['PtahMemory', 'DecayJob'].join(''))),
    ).toBe(false);
    expect(child.isRegistered(MEMORY_TOKENS.MEMORY_RETENTION_SERVICE)).toBe(
      true,
    );
    expect(child.isRegistered(MEMORY_TOKENS.OBSERVATION_RETENTION_STORE)).toBe(
      true,
    );
    expect(child.isRegistered(MEMORY_TOKENS.MEMORY_RETENTION_LIMITS)).toBe(
      true,
    );
    expect(child.isRegistered(MEMORY_TOKENS.MEMORY_LIFECYCLE_STORE)).toBe(true);
    expect(child.isRegistered(MEMORY_TOKENS.MEMORY_LIFECYCLE_SERVICE)).toBe(
      true,
    );
    expect(child.isRegistered(PERSISTENCE_TOKENS.SQLITE_PAGE_RECLAIMER)).toBe(
      true,
    );
    expect(child.resolve(MEMORY_TOKENS.MEMORY_RETENTION_LIMITS)).toBe(
      MEMORY_RETENTION_LIMITS,
    );
  });

  it('resolves singleton lifecycle collaborators', () => {
    const child = buildContainer();
    const store = child.resolve(MEMORY_TOKENS.MEMORY_LIFECYCLE_STORE);
    const service = child.resolve(MEMORY_TOKENS.MEMORY_LIFECYCLE_SERVICE);
    expect(store).toBeInstanceOf(MemoryLifecycleStore);
    expect(service).toBeInstanceOf(MemoryLifecycleService);
    expect(child.resolve(MEMORY_TOKENS.MEMORY_LIFECYCLE_STORE)).toBe(store);
    expect(child.resolve(MEMORY_TOKENS.MEMORY_LIFECYCLE_SERVICE)).toBe(service);
  });

  it('resolved graph calls lifecycle and exposes counters by archiving a real row', async () => {
    const child = buildContainer();
    const service = child.resolve<MemoryRetentionService>(
      MEMORY_TOKENS.MEMORY_RETENTION_SERVICE,
    );
    expect(service).toBeInstanceOf(MemoryRetentionService);
    expect(child.resolve(MEMORY_TOKENS.MEMORY_RETENTION_SERVICE)).toBe(service);
    expect(
      child.resolve(MEMORY_TOKENS.OBSERVATION_RETENTION_STORE),
    ).toBeInstanceOf(ObservationRetentionStore);

    seedObservations(t.raw, [
      {
        sessionId: 'a',
        kind: 'tool-use',
        capturedAt: Date.now(),
        processedAt: null,
      },
      {
        sessionId: 'a',
        kind: 'tool-use',
        capturedAt: Date.now(),
        processedAt: null,
      },
    ]);
    const health = service.storageHealth();
    expect(health.observations.pendingRows).toBe(2);
    expect(health.autoVacuumIncremental).toBe(true);
    expect(health.dbBytes).toBeGreaterThan(0);
    expect(health.readErrors).toBeUndefined();

    const runAt = Date.now() + 2 * 3_600_000;
    seedMemory(t.raw, {
      id: 'di-old-recall',
      workspaceRoot: '/di-reach',
      lastUsedAt: runAt - 31 * 24 * 3_600_000,
    });
    const report = await service.run({
      signal: new AbortController().signal,
      isOnBattery: () => false,
      msSinceForegroundActivity: () => Number.POSITIVE_INFINITY,
      now: () => runAt,
    });
    expect(report.status).not.toBe('skipped');
    if (report.status === 'skipped')
      throw new Error('run unexpectedly skipped');
    expect(report.error).toBeNull();
    expect(typeof report.memoriesArchived).toBe('number');
    expect(report.memoriesArchived).toBe(1);
    expect(
      t.raw
        .prepare('SELECT tier FROM memories WHERE id = ?')
        .get('di-old-recall'),
    ).toEqual({ tier: 'archival' });
  });

  it('wires the registered MEMORY_SEARCH into the curator so a pass queries tier 2 in its workspace', async () => {
    const child = buildContainer();
    const zeroEmbedder = {
      dim: 384,
      embed: async (texts: readonly string[]) =>
        texts.map(() => new Float32Array(384)),
    } as unknown as IEmbedder;
    // The host worker is not available under Jest; a local embedder keeps the
    // real search and store classes on their vector path.
    child.register(PERSISTENCE_TOKENS.EMBEDDER, { useValue: zeroEmbedder });
    child.register(MEMORY_CONTRACT_TOKENS.COMPACTION_CALLBACK_REGISTRY, {
      useValue: { register: () => () => undefined },
    });
    child.register(MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER, {
      useValue: { read: async () => '' },
    });
    const draft = {
      kind: 'fact' as const,
      subject: 'di reach subject',
      content: 'di reach content',
      salienceHint: 0.5,
    };
    const llm: ICuratorLLM = {
      extract: jest
        .fn()
        .mockResolvedValue({ status: 'extracted', drafts: [draft] }),
      resolve: jest.fn().mockResolvedValue([{ ...draft, mergeTargetId: null }]),
    } as unknown as ICuratorLLM;
    child.register(MEMORY_TOKENS.CURATOR_LLM, { useValue: llm });
    // KnowledgeAgentService needs agent-sdk tokens this lib does not register;
    // the curator takes it optionally and only for the corpus auto-rebuild.
    child.register(MEMORY_TOKENS.KNOWLEDGE_AGENT_SERVICE, {
      useValue: { rebuildCorpus: async () => undefined },
    });

    // An exact-subject tier-1 match, so Gate 2 D4 = B runs tier 2.
    seedMemory(t.raw, { id: 'di-tier1', workspaceRoot: '/di-reach' });
    t.raw
      .prepare('UPDATE memories SET subject = ? WHERE id = ?')
      .run('di reach subject', 'di-tier1');

    const search = child.resolve<MemorySearchService>(
      MEMORY_TOKENS.MEMORY_SEARCH,
    );
    const searchRich = jest.spyOn(search, 'searchRich');
    const curator = child.resolve<MemoryCuratorService>(
      MEMORY_TOKENS.MEMORY_CURATOR,
    );
    expect(curator).toBeInstanceOf(MemoryCuratorService);
    const coordinator = child.resolve(MEMORY_TOKENS.REEMBED_COORDINATOR);
    expect(child.resolve('memory.reembedCoordinator')).toBe(coordinator);
    const router = child.resolve(MEMORY_TOKENS.EMBEDDING_ROUTER);
    expect(child.resolve('memory.codeQueryResolver')).toBe(router);
    expect(child.resolve('memory.queryResolver')).toBe(router);
    expect(child.resolve(MEMORY_TOKENS.MEMORY_STORE)).toHaveProperty(
      'coordinator',
      coordinator,
    );
    expect(child.resolve(MEMORY_TOKENS.CODE_SYMBOL_STORE)).toHaveProperty(
      'resolver',
      router,
    );
    expect(child.resolve(MEMORY_TOKENS.EMBEDDER_STATUS)).toHaveProperty(
      'coordinator',
      coordinator,
    );

    const stats = await curator.curate({
      sessionId: 'di-reach-session',
      workspaceRoot: '/di-reach',
      transcript: '{"type":"user","content":"remember the di reach"}',
    });

    expect(stats.outcome).toBe('ran');
    expect(searchRich).toHaveBeenCalledWith(
      'di reach subject di reach content',
      5,
      '/di-reach',
    );
    expect(
      (llm.resolve as jest.Mock).mock.calls[0][1].map(
        (c: { id: string }) => c.id,
      ),
    ).toContain('di-tier1');
  });

  it('supplies the governor to the retention service when registered', () => {
    const child = buildContainer();
    const governor = { isClear: jest.fn(() => true), whenClear: jest.fn() };
    child.register(TOKENS.BACKGROUND_WORK_GOVERNOR, { useValue: governor });
    const service = child.resolve<MemoryRetentionService>(
      MEMORY_TOKENS.MEMORY_RETENTION_SERVICE,
    );
    expect((service as unknown as { governor: unknown }).governor).toBe(
      governor,
    );
  });

  describe('bot memory ownership (bots phase 2a)', () => {
    const ROOT = '/work/w1';
    const BOT = { id: 'bot-a' } as unknown as BotRecord;

    /** Calls `onRegister` for every `register` (and `registerInstance`) call. */
    function interceptRegister(
      child: DependencyContainer,
      onRegister: (token: InjectionToken<unknown>) => void,
    ): void {
      const original = child.register.bind(child) as (
        ...args: unknown[]
      ) => DependencyContainer;
      jest.spyOn(child, 'register').mockImplementation(((
        token: InjectionToken<unknown>,
        ...rest: unknown[]
      ) => {
        onRegister(token);
        return original(token, ...rest);
      }) as DependencyContainer['register']);
    }

    /** Builds a container whose registrar throws when `failAt` is registered. */
    function buildFailingContainer(
      failAt: InjectionToken<unknown>,
    ): DependencyContainer {
      let captured: DependencyContainer | undefined;
      expect(() =>
        buildContainer((child) => {
          captured = child;
          interceptRegister(child, (token) => {
            if (token === failAt) throw new Error('injected registrar failure');
          });
        }),
      ).toThrow('injected registrar failure');
      if (!captured) throw new Error('container was not built');
      jest.restoreAllMocks();
      return captured;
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

    it('registers the gate first as incomplete and completes it last', () => {
      const tokens: InjectionToken<unknown>[] = [];
      const gateWhileOwnerRegistered: boolean[] = [];
      const built = buildContainer((c) => {
        interceptRegister(c, (token) => {
          tokens.push(token);
          if (token === BOTS_TOKENS.RETENTION_PARTICIPANT) {
            gateWhileOwnerRegistered.push(
              c.resolve<MemoryOwnershipGate>(
                MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE,
              ).registrationComplete,
            );
          }
        });
      });
      expect(tokens[0]).toBe(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE);
      expect(
        tokens.filter((t) => t === MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE),
      ).toHaveLength(1);
      // The participant is the last owner registration; the gate is still open.
      expect(gateWhileOwnerRegistered).toEqual([false]);
      expect(
        built.resolve<MemoryOwnershipGate>(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE)
          .registrationComplete,
      ).toBe(true);
      expect(isMemoryOwnershipComplete(built)).toBe(true);
    });

    it('resolves every owner token to its implementation type', () => {
      const child = buildContainer();
      const liveness = child.resolve(
        MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS,
      );
      expect(liveness).toBeInstanceOf(MemoryOwnerLiveness);
      expect(
        child.resolve(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION),
      ).toBeInstanceOf(SqliteBotSessionProvenance);
      expect(
        child.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER),
      ).toBeInstanceOf(MemoryOwnerResolver);
      expect(
        child.resolve(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION),
      ).toBeInstanceOf(BotMemoryAdmission);
      const access = child.resolve(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS);
      expect(access).toBeInstanceOf(BotMemoryAccess);
      // Owned upsert goes through the registrar's single MemoryWriterAdapter.
      expect((access as unknown as { writer: unknown }).writer).toBe(
        child.resolve(PLATFORM_TOKENS.MEMORY_WRITER),
      );
      // Singleton: every owner service shares one liveness instance.
      expect(child.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)).toBe(
        liveness,
      );
      const participants = child.resolveAll<BotRetentionParticipant>(
        BOTS_TOKENS.RETENTION_PARTICIPANT,
      );
      expect(participants).toHaveLength(1);
      expect(participants[0]).toBeInstanceOf(MemoryBotRetentionParticipant);
    });

    it('a throw after MEMORY_READER/MEMORY_LISTER are bound fails the registrar and leaves the gate incomplete', () => {
      const child = buildFailingContainer(MEMORY_TOKENS.CORPUS_STORE);
      expect(child.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_READER)).toBe(
        true,
      );
      expect(child.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER)).toBe(
        true,
      );
      expect(
        child.resolve<MemoryOwnershipGate>(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE)
          .registrationComplete,
      ).toBe(false);
      expect(isMemoryOwnershipComplete(child)).toBe(false);
      expect(
        child.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER),
      ).toBe(false);
    });

    it('a throw inside owner registration leaves bound owner services refusing MEMORY_UNAVAILABLE', () => {
      const child = buildFailingContainer(BOTS_TOKENS.RETENTION_PARTICIPANT);
      expect(isMemoryOwnershipComplete(child)).toBe(false);
      const resolver = child.resolve<IMemoryOwnerResolver>(
        MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
      );
      expect(resolver).toBeInstanceOf(MemoryOwnerResolver);
      expect(codeOf(() => resolver.resolveForSession('s-1', ROOT))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      const admission = child.resolve<IBotMemoryAdmission>(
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
    });

    it('a throw inside owner registration leaves the surviving liveness and association ports refusing', () => {
      // The default test DB has no `bots` table; 0084 adds it so the bot is
      // genuinely live and only the incomplete gate can refuse it.
      t.raw.exec(migrationSql(84));
      t.raw
        .prepare(
          `INSERT INTO bots (id, schema_version, revision, definition_json, scope_kind,
             workspace_root, name, enabled, created_at, updated_at)
           VALUES (?, 1, 1, '{}', 'user', NULL, 'fixture-bot', 1, 1, 1)`,
        )
        .run(FIXTURE_BOT_A);
      const child = buildFailingContainer(BOTS_TOKENS.RETENTION_PARTICIPANT);
      expect(isMemoryOwnershipComplete(child)).toBe(false);

      const liveness = child.resolve<IMemoryOwnerLiveness>(
        MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS,
      );
      expect(liveness.isLive(FIXTURE_BOT_A)).toBe(false);

      const association = child.resolve<IBotSessionAssociation>(
        MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION,
      );
      expect(
        codeOf(() =>
          association.registerRoot({
            sessionId: 's-1',
            botId: FIXTURE_BOT_A,
            workspaceRoot: ROOT,
          }),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      const rows = t.raw
        .prepare('SELECT COUNT(*) AS n FROM bot_session_provenance')
        .get() as { n: number };
      expect(rows.n).toBe(0);
    });

    it('registerUnavailableMemoryOwnership refuses resolver, access, admission and retention', async () => {
      const child = buildFailingContainer(MEMORY_TOKENS.CORPUS_STORE);
      registerUnavailableMemoryOwnership(child);

      const resolver = child.resolve<IMemoryOwnerResolver>(
        MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
      );
      expect(codeOf(() => resolver.resolveForSession('s-1', null))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      const admission = child.resolve<IBotMemoryAdmission>(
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
      const access = child.resolve<IBotMemoryAccess>(
        MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
      );
      expect(access).toBe(NullBotMemoryAccess);
      await expect(
        access.search(admittedAccess(), 'q', 5),
      ).rejects.toMatchObject({ code: 'MEMORY_UNAVAILABLE' });
      await expect(
        access.upsertOwned(admittedAccess(), {} as never),
      ).rejects.toMatchObject({ code: 'MEMORY_UNAVAILABLE' });

      const participants = child.resolveAll<BotRetentionParticipant>(
        BOTS_TOKENS.RETENTION_PARTICIPANT,
      );
      expect(participants).toHaveLength(1);
      expect(participants[0]).toBeInstanceOf(
        UnavailableMemoryRetentionParticipant,
      );
      expect(participants[0].ownsMemory).toBe(true);
      expect(participants[0].inspect(BOT).supported).toBe(false);
    });

    it('registerUnavailableMemoryOwnership overrides existing owner bindings (last registration wins)', () => {
      const child = buildFailingContainer(BOTS_TOKENS.RETENTION_PARTICIPANT);
      // Simulate a participant bound before the failure: the gated real one.
      child.register(BOTS_TOKENS.RETENTION_PARTICIPANT, {
        useClass: MemoryBotRetentionParticipant,
      });
      registerUnavailableMemoryOwnership(child);
      expect(child.resolve(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS)).toBe(
        NullBotMemoryAccess,
      );
      expect(
        codeOf(() =>
          child
            .resolve<IMemoryOwnerResolver>(
              MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
            )
            .resolveForSession('s-1', null),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      const participants = child.resolveAll<BotRetentionParticipant>(
        BOTS_TOKENS.RETENTION_PARTICIPANT,
      );
      expect(participants.map((p) => p.constructor)).toEqual([
        MemoryBotRetentionParticipant,
        UnavailableMemoryRetentionParticipant,
      ]);
      // Both refuse: the gated real participant reports unsupported too.
      for (const participant of participants) {
        expect(participant.ownsMemory).toBe(true);
        expect(participant.inspect(BOT).supported).toBe(false);
      }
    });

    it('isMemoryOwnershipComplete is false without a gate and for an incomplete gate', () => {
      const bare = container.createChildContainer();
      expect(isMemoryOwnershipComplete(bare)).toBe(false);
      const gate: MemoryOwnershipGate = { registrationComplete: false };
      bare.registerInstance(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE, gate);
      expect(isMemoryOwnershipComplete(bare)).toBe(false);
      gate.registrationComplete = true;
      expect(isMemoryOwnershipComplete(bare)).toBe(true);
    });
  });
});
