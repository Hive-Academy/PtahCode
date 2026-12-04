import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import { MemoryOwnershipError } from '@ptah-extension/memory-contracts';
import type { BotLivenessReader } from '@ptah-extension/persistence-sqlite';
import {
  MemoryOwnerLiveness,
  type MemoryOwnershipConnection,
} from './memory-owner-liveness';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_NOW,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function unavailableCode(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return undefined;
}

describe('MemoryOwnerLiveness over the fixture database', () => {
  let fixture: MemoryOwnershipFixture;

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger(),
      prefix: 'ptah-memory-liveness-',
    });
    fixture.seedBot(FIXTURE_BOT_A);
  });

  afterEach(() => fixture.close());

  it('reports an existing bot as live', () => {
    expect(fixture.liveness.isLive(FIXTURE_BOT_A)).toBe(true);
  });

  it('reports an unknown bot as not live', () => {
    expect(fixture.liveness.isLive(FIXTURE_BOT_C)).toBe(false);
  });

  it('keeps an archived bot live', () => {
    fixture.db
      // An archived bot is disabled (bots CHECK constraint).
      .prepare('UPDATE bots SET archived_at = ?, enabled = 0 WHERE id = ?')
      .run(FIXTURE_NOW, FIXTURE_BOT_A);
    expect(fixture.liveness.isLive(FIXTURE_BOT_A)).toBe(true);
  });

  it.each(['keep', 'purge'] as const)(
    'sees a tombstone (%s) committed on a second connection',
    (retention) => {
      fixture.seedMemory({
        id: 'mem-a',
        ownerBotId: FIXTURE_BOT_A,
        workspaceRoot: '/fixture/w1',
      });
      expect(fixture.liveness.isLive(FIXTURE_BOT_A)).toBe(true);
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, retention);
      expect(fixture.liveness.isLive(FIXTURE_BOT_A)).toBe(false);
      const left = fixture.db
        .prepare('SELECT COUNT(*) AS n FROM memories WHERE owner_bot_id = ?')
        .get(FIXTURE_BOT_A) as { n: number };
      expect(left.n).toBe(retention === 'keep' ? 1 : 0);
    },
  );

  it.each(['', '   '])('treats the blank id %p as not live', (id) => {
    expect(fixture.liveness.isLive(id)).toBe(false);
  });

  it('is available with a complete gate and an open connection', () => {
    expect(() => fixture.liveness.assertAvailable()).not.toThrow();
  });

  it('refuses while registration is incomplete', () => {
    fixture.gate.registrationComplete = false;
    expect(unavailableCode(() => fixture.liveness.assertAvailable())).toBe(
      'MEMORY_UNAVAILABLE',
    );
  });

  it('reports a live bot as not live while registration is incomplete', () => {
    expect(fixture.liveness.isLive(FIXTURE_BOT_A)).toBe(true);
    fixture.gate.registrationComplete = false;
    expect(fixture.liveness.isLive(FIXTURE_BOT_A)).toBe(false);
  });

  it('refuses once the connection is closed', () => {
    fixture.connection.close();
    expect(unavailableCode(() => fixture.liveness.assertAvailable())).toBe(
      'MEMORY_UNAVAILABLE',
    );
  });
});

describe('MemoryOwnerLiveness.assertAvailable with a stub connection', () => {
  const bots: BotLivenessReader = { findLiveById: jest.fn(() => null) };

  const make = (
    connection: MemoryOwnershipConnection,
    registrationComplete = true,
  ): MemoryOwnerLiveness =>
    new MemoryOwnerLiveness(bots, connection, { registrationComplete });

  it('refuses when the connection reports itself unavailable', () => {
    const liveness = make({
      isOpen: true,
      unavailable: { reason: 'migration_failed', detail: 'boom' },
    } as unknown as MemoryOwnershipConnection);
    expect(unavailableCode(() => liveness.assertAvailable())).toBe(
      'MEMORY_UNAVAILABLE',
    );
  });

  it('refuses when the connection is not open', () => {
    const liveness = make({ isOpen: false, unavailable: null });
    expect(unavailableCode(() => liveness.assertAvailable())).toBe(
      'MEMORY_UNAVAILABLE',
    );
  });

  it('checks the gate before the connection', () => {
    const liveness = make({ isOpen: true, unavailable: null }, false);
    let message = '';
    try {
      liveness.assertAvailable();
    } catch (error: unknown) {
      if (!(error instanceof MemoryOwnershipError)) throw error;
      message = error.message;
    }
    expect(message).toMatch(/registration is incomplete/);
  });

  it('reports a live bot as not live while registration is incomplete', () => {
    const live: BotLivenessReader = {
      findLiveById: jest.fn(() => ({ id: FIXTURE_BOT_A })),
    } as unknown as BotLivenessReader;
    const liveness = new MemoryOwnerLiveness(
      live,
      { isOpen: true, unavailable: null },
      { registrationComplete: false },
    );
    expect(liveness.isLive(FIXTURE_BOT_A)).toBe(false);
    expect(live.findLiveById).not.toHaveBeenCalled();
  });

  it('never queries the repository for a blank id', () => {
    const liveness = make({ isOpen: true, unavailable: null });
    expect(liveness.isLive('')).toBe(false);
    expect(bots.findLiveById).not.toHaveBeenCalled();
  });
});
