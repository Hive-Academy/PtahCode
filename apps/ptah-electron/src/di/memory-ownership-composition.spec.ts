/**
 * Electron composition of bot-private memory ownership (TASK_2026_2391, B8).
 *
 * Electron phase 2 (`phase-2-libraries.ts`) calls
 * `registerPersistenceSqliteServices` and then `registerMemoryCuratorServices`;
 * the second binds the owner services and completes the ownership gate. This
 * spec runs that same pair against a temp-file database path and proves each
 * owner token resolves to its real implementation type. The resolver must be
 * bound: without it a bot session's transcript is captured as ordinary memory.
 */
import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS, registerSdkServices } from '@ptah-extension/agent-sdk';
import { BOTS_TOKENS } from '@ptah-extension/bots';
import {
  MEMORY_CONTRACT_TOKENS,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import {
  BotMemoryAccess,
  BotMemoryAdmission,
  MemoryBotRetentionParticipant,
  MemoryOwnerLiveness,
  MemoryOwnerResolver,
  MemorySearchService,
  MemoryStore,
  SqliteBotSessionProvenance,
  isMemoryOwnershipComplete,
  registerMemoryCuratorServices,
  registerUnavailableMemoryOwnership,
} from '@ptah-extension/memory-curator';
import {
  PERSISTENCE_TOKENS,
  registerPersistenceSqliteServices,
  SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { NoopTracer, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { EXPECTED_RESOLVABLE_TOKENS } from './expected-resolvable';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

describe('Electron memory ownership composition (TASK_2026_2391)', () => {
  let dir: string;
  let c: DependencyContainer;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ptah-electron-memory-ownership-'));
    c = rootContainer.createChildContainer();
  });

  afterEach(async () => {
    try {
      if (c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION)) {
        // Idempotent; the connection is never opened by this spec.
        c.resolve<SqliteConnectionService>(
          PERSISTENCE_TOKENS.SQLITE_CONNECTION,
        ).close();
      }
      await c.dispose();
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  });

  /** Phase-2 production order: persistence, then the memory curator, no catch. */
  function composeElectronPhase2(logger = makeLogger()): void {
    c.register(TOKENS.LOGGER, { useValue: logger });
    c.register(PERSISTENCE_TOKENS.SQLITE_DB_PATH, {
      useValue: join(dir, 'ptah.db'),
    });
    c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: {
        getConfiguration: (_s: string, _k: string, def?: unknown) => def,
      },
    });
    c.register(PLATFORM_TOKENS.TRACER, { useValue: new NoopTracer() });
    registerPersistenceSqliteServices(c, logger);
    registerMemoryCuratorServices(c, logger);
  }

  it('resolves the SDK prompt injector with the Electron memory reader and lister', () => {
    const logger = makeLogger();
    c.registerInstance(TOKENS.LOGGER, logger);
    const subscribe = () => ({ dispose: jest.fn() });
    c.registerInstance(TOKENS.CONFIG_MANAGER, { watch: subscribe });
    c.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, {
      onDidChange: subscribe,
    });
    // Electron registers the SDK before persistence and the curator.
    registerSdkServices(c, logger);
    composeElectronPhase2(logger);

    expect(c.resolve(SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR)).toMatchObject({
      memoryReader: expect.any(MemorySearchService),
      memoryLister: expect.any(MemoryStore),
    });
  });

  it('completes the ownership gate', () => {
    composeElectronPhase2();
    expect(isMemoryOwnershipComplete(c)).toBe(true);
  });

  it('resolves every owner token to its real implementation type', () => {
    composeElectronPhase2();
    expect(c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER)).toBe(
      true,
    );
    expect(
      c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER),
    ).toBeInstanceOf(MemoryOwnerResolver);
    const liveness = c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS);
    expect(liveness).toBeInstanceOf(MemoryOwnerLiveness);
    expect(c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)).toBe(
      liveness,
    );
    expect(
      c.resolve(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION),
    ).toBeInstanceOf(SqliteBotSessionProvenance);
    expect(c.resolve(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS)).toBeInstanceOf(
      BotMemoryAccess,
    );
    expect(
      c.resolve(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION),
    ).toBeInstanceOf(BotMemoryAdmission);
    const participants = c.resolveAll(BOTS_TOKENS.RETENTION_PARTICIPANT);
    expect(participants).toHaveLength(1);
    expect(participants[0]).toBeInstanceOf(MemoryBotRetentionParticipant);
  });

  it('binds refusing owner services after a skipped curator registration', () => {
    // Phase 2 catches curator failures (non-fatal) and then applies this
    // fallback when the gate is incomplete; mirror that order here.
    const logger = makeLogger();
    c.register(TOKENS.LOGGER, { useValue: logger });
    c.register(PERSISTENCE_TOKENS.SQLITE_DB_PATH, {
      useValue: join(dir, 'ptah.db'),
    });
    registerPersistenceSqliteServices(c, logger);
    expect(isMemoryOwnershipComplete(c)).toBe(false);
    registerUnavailableMemoryOwnership(c);
    const resolver = c.resolve<IMemoryOwnerResolver>(
      MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
    );
    expect(() => resolver.resolveForSession('session-1', dir)).toThrow(
      expect.objectContaining({ code: 'MEMORY_UNAVAILABLE' }),
    );
    for (const participant of c.resolveAll<{ ownsMemory: boolean }>(
      BOTS_TOKENS.RETENTION_PARTICIPANT,
    )) {
      expect(participant.ownsMemory).toBe(true);
    }
  });

  it('applies the ownership fallback after the non-fatal curator catch in phase 2', () => {
    const source = readFileSync(
      join(__dirname, 'phase-2-libraries.ts'),
      'utf8',
    );
    const curator = source.indexOf('registerMemoryCuratorServices(container');
    const skipped = source.indexOf('Memory curator registration skipped');
    const fallback = source.indexOf(
      'registerUnavailableMemoryOwnership(container)',
    );
    expect(curator).toBeGreaterThan(-1);
    expect(skipped).toBeGreaterThan(curator);
    expect(fallback).toBeGreaterThan(skipped);
    expect(
      source
        .slice(skipped, fallback)
        .includes('isMemoryOwnershipComplete(container)'),
    ).toBe(true);
  });

  it('lists the six owner tokens in the Electron resolvable census', () => {
    for (const [name, token] of [
      ['MEMORY_OWNER_LIVENESS', MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS],
      [
        'BOT_SESSION_ASSOCIATION',
        MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION,
      ],
      ['MEMORY_OWNER_RESOLVER', MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER],
      ['BOT_MEMORY_ACCESS', MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS],
      ['BOT_MEMORY_ADMISSION', MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION],
      ['BOT_RETENTION_PARTICIPANT', BOTS_TOKENS.RETENTION_PARTICIPANT],
    ] as const) {
      expect(
        EXPECTED_RESOLVABLE_TOKENS.some(
          ([entry, value]) => entry === name && value === token,
        ),
      ).toBe(true);
    }
  });
});
