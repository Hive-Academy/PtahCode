import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  MemoryOwnershipError,
  isAdmittedBotAccess,
  type BotSessionProvenance,
  type BotSessionRole,
  type CaptureOwnerResolution,
  type IBotMemoryAdmission,
  type IBotSessionAssociation,
  type MemoryOwnershipErrorCode,
} from '@ptah-extension/memory-contracts';
import { SqliteBotRepository } from '@ptah-extension/persistence-sqlite';
import type {
  BotDefinitionV2,
  BotMemoryScope,
  BotScope,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { BotMemoryAdmission } from './bot-memory-admission';
import { ORDINARY_QUEUE_SCOPE } from './memory-partition';
import {
  MAX_DELEGATE_CHAIN_DEPTH,
  MemoryOwnerResolver,
  captureQueueScope,
  type MemoryOwnerResolverLiveness,
} from './memory-owner-resolver';
import {
  FIXTURE_ROOT_W1 as W1,
  FIXTURE_ROOT_W2 as W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

function makeLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function definition(
  scope: BotScope,
  memoryScope: BotMemoryScope,
): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Bot',
    description: '',
    instructions: 'Help',
    scope,
    runtime: { kind: 'default' },
    memoryScope,
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: false,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    origin: { kind: 'manual' },
  };
}

function refusal(run: () => unknown): MemoryOwnershipErrorCode {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  throw new Error('expected a MemoryOwnershipError refusal');
}

/**
 * In-memory provenance with the full association surface. The resolver may
 * only call `get`; every write records the call so `afterEach` fails the test.
 */
class FakeProvenance implements IBotSessionAssociation {
  readonly rows = new Map<string, BotSessionProvenance>();
  readonly getCalls: string[] = [];
  readonly writeCalls: string[] = [];
  failOn: string | null = null;

  registerRoot(): void {
    this.writeCalls.push('registerRoot');
  }
  registerChild(): void {
    this.writeCalls.push('registerChild');
  }
  markUnresolved(): void {
    this.writeCalls.push('markUnresolved');
  }
  rekey(): void {
    this.writeCalls.push('rekey');
  }
  rekeyInTransaction(): void {
    this.writeCalls.push('rekeyInTransaction');
  }

  get(sessionId: string): BotSessionProvenance | null {
    this.getCalls.push(sessionId);
    if (this.failOn === sessionId || this.failOn === '*') {
      throw new Error('database is locked');
    }
    return this.rows.get(sessionId) ?? null;
  }

  root(sessionId: string, botId: string, workspaceRoot: string): void {
    this.rows.set(sessionId, {
      state: 'active',
      sessionId,
      role: 'root',
      botId,
      workspaceRoot,
      parentSessionId: null,
      viaAlias: null,
    });
  }

  child(
    sessionId: string,
    parentSessionId: string | null,
    botId: string,
    workspaceRoot: string,
  ): void {
    this.rows.set(sessionId, {
      state: 'active',
      sessionId,
      role: 'child',
      botId,
      workspaceRoot,
      parentSessionId,
      viaAlias: null,
    });
  }

  refused(sessionId: string, role: BotSessionRole, reason: string): void {
    this.rows.set(sessionId, {
      state: 'refused',
      sessionId,
      role,
      botId: null,
      workspaceRoot: null,
      parentSessionId: null,
      refusalReason: reason,
      viaAlias: null,
    });
  }
}

describe('MemoryOwnerResolver (real fixture DB, fake provenance)', () => {
  let fixture: MemoryOwnershipFixture;
  let logger: ReturnType<typeof makeLogger>;
  let provenance: FakeProvenance;
  let admission: BotMemoryAdmission;
  let admitSpy: jest.SpyInstance;
  let resolver: MemoryOwnerResolver;
  /** user scope, private memory */
  let botA: string;
  /** user scope, private memory (a different bot) */
  let botB: string;
  /** workspace scope W1, workspace memory W1 */
  let botC: string;

  function build(
    liveness: MemoryOwnerResolverLiveness = fixture.liveness,
    admitter: IBotMemoryAdmission = admission,
  ): MemoryOwnerResolver {
    return new MemoryOwnerResolver(
      provenance,
      admitter,
      liveness,
      logger as unknown as Logger,
    );
  }

  beforeEach(async () => {
    logger = makeLogger();
    fixture = await createMemoryOwnershipFixture({
      logger: logger as unknown as Logger,
      prefix: 'ptah-owner-resolver-',
    });
    const repo = new SqliteBotRepository(fixture.connection, logger);
    const save = (bot: BotDefinitionV2): string => {
      repo.save(bot, null);
      return bot.id;
    };
    botA = save(definition({ kind: 'user' }, { kind: 'private' }));
    botB = save(definition({ kind: 'user' }, { kind: 'private' }));
    botC = save(
      definition(
        { kind: 'workspace', workspaceRoot: W1 },
        { kind: 'workspace', workspaceRoot: W1 },
      ),
    );
    admission = new BotMemoryAdmission(
      repo,
      fixture.liveness,
      logger as unknown as Logger,
    );
    admitSpy = jest.spyOn(admission, 'admit');
    provenance = new FakeProvenance();
    resolver = build();
  });

  afterEach(() => {
    // The resolver only reads provenance on every path, refusals included.
    expect(provenance.writeCalls).toEqual([]);
    fixture.close();
  });

  it('has no queue or transcript dependency (provenance, admission, liveness, logger)', () => {
    // A refusal therefore cannot drain a queue or read a transcript.
    expect(MemoryOwnerResolver.length).toBe(4);
  });

  describe('ordinary sessions', () => {
    it('returns none when the lookup succeeds and finds no row', () => {
      const result = resolver.resolveForSession('s-ordinary', W1);
      expect(result).toEqual({ kind: 'none' });
      expect(captureQueueScope(result)).toBe(ORDINARY_QUEUE_SCOPE);
      expect(admitSpy).not.toHaveBeenCalled();
    });

    it('defers an ordinary session when the gate is incomplete (F9)', () => {
      fixture.gate.registrationComplete = false;
      expect(refusal(() => resolver.resolveForSession('s-ordinary', W1))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(provenance.getCalls).toEqual([]);
    });

    it('maps an untyped gate failure to MEMORY_UNAVAILABLE', () => {
      resolver = build({
        isLive: () => true,
        assertAvailable: () => {
          throw new Error('boom');
        },
      });
      expect(refusal(() => resolver.resolveForSession('s', W1))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(logger.error).toHaveBeenCalled();
    });

    it('maps a lookup failure to MEMORY_UNAVAILABLE, never none', () => {
      provenance.failOn = 's-ordinary';
      expect(refusal(() => resolver.resolveForSession('s-ordinary', W1))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(logger.error).toHaveBeenCalledWith(
        '[MemoryOwnerResolver] provenance lookup failed',
        expect.any(Error),
      );
      expect(admitSpy).not.toHaveBeenCalled();
    });
  });

  describe('root bot sessions', () => {
    it('admits a private-memory bot at its provenance root', () => {
      provenance.root('s-root', botA, W1);
      const result = resolver.resolveForSession('s-root', W1);
      if (result.kind !== 'bot') throw new Error('expected a bot resolution');
      expect(isAdmittedBotAccess(result.access)).toBe(true);
      expect(result.access.principalBotId).toBe(botA);
      expect(result.access.partition).toEqual({
        kind: 'owned',
        ownerBotId: botA,
        root: W1,
      });
      expect(admitSpy).toHaveBeenCalledWith({
        botId: botA,
        runRoot: W1,
        requested: { root: W1 },
      });
      expect(captureQueueScope(result)).toEqual({
        kind: 'bot',
        actingBotId: botA,
        ownerBotId: botA,
        root: W1,
      });
    });

    it('admits a workspace-memory bot with a NULL queue owner', () => {
      provenance.root('s-root', botC, W1);
      const result = resolver.resolveForSession('s-root', null);
      expect(captureQueueScope(result)).toEqual({
        kind: 'bot',
        actingBotId: botC,
        ownerBotId: null,
        root: W1,
      });
    });

    it('accepts a cwd that canonicalises to the provenance root', () => {
      provenance.root('s-root', botA, W1);
      expect(resolver.resolveForSession('s-root', `${W1}/`).kind).toBe('bot');
    });

    it('refuses a cwd at another root before admission', () => {
      provenance.root('s-root', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-root', W2))).toBe(
        'ROOT_RULE_VIOLATION',
      );
      expect(refusal(() => resolver.resolveForSession('s-root', ' '))).toBe(
        'ROOT_RULE_VIOLATION',
      );
      expect(admitSpy).not.toHaveBeenCalled();
    });

    it('refuses a refused root row with PROVENANCE_UNRESOLVED', () => {
      provenance.refused('s-root', 'root', 'conflicting-registration');
      expect(refusal(() => resolver.resolveForSession('s-root', W1))).toBe(
        'PROVENANCE_UNRESOLVED',
      );
      expect(admitSpy).not.toHaveBeenCalled();
    });

    it('refuses a tombstoned bot with OWNER_NOT_LIVE', () => {
      provenance.root('s-root', botA, W1);
      fixture.tombstoneOnSecondConnection(botA, 'keep');
      expect(refusal(() => resolver.resolveForSession('s-root', W1))).toBe(
        'OWNER_NOT_LIVE',
      );
    });

    it('passes a typed admission refusal through', () => {
      // botC's definition is scoped to W1.
      provenance.root('s-root', botC, W2);
      expect(refusal(() => resolver.resolveForSession('s-root', W2))).toBe(
        'ROOT_RULE_VIOLATION',
      );
    });

    it('maps an untyped admission failure to MEMORY_UNAVAILABLE', () => {
      provenance.root('s-root', botA, W1);
      resolver = build(fixture.liveness, {
        admit: () => {
          throw new Error('boom');
        },
      });
      expect(refusal(() => resolver.resolveForSession('s-root', W1))).toBe(
        'MEMORY_UNAVAILABLE',
      );
    });
  });

  describe('delegate probes', () => {
    it('admits a child whose parent chain reaches a live root', () => {
      provenance.root('s-root', botA, W1);
      provenance.child('s-child', 's-root', botA, W1);
      provenance.child('s-grandchild', 's-child', botA, W1);
      const result = resolver.resolveForSession('s-grandchild', W1);
      if (result.kind !== 'bot') throw new Error('expected a bot resolution');
      expect(result.access.principalBotId).toBe(botA);
      expect(provenance.getCalls).toEqual(['s-grandchild', 's-child', 's-root']);
    });

    it('refuses a refused child row', () => {
      provenance.refused('s-child', 'child', 'parent-unknown');
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
      expect(admitSpy).not.toHaveBeenCalled();
    });

    it('refuses a child whose parent is missing', () => {
      provenance.child('s-child', 's-gone', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
      expect(admitSpy).not.toHaveBeenCalled();
    });

    it('refuses a child with no parent id', () => {
      provenance.child('s-child', null, botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
    });

    it('refuses a child whose parent is refused', () => {
      provenance.refused('s-root', 'root', 'conflicting-registration');
      provenance.child('s-child', 's-root', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
    });

    it('refuses a child whose parent belongs to another bot', () => {
      provenance.root('s-root', botB, W1);
      provenance.child('s-child', 's-root', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
    });

    it('refuses a child whose parent runs at another root', () => {
      provenance.root('s-root', botA, W2);
      provenance.child('s-child', 's-root', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
    });

    it('refuses a child whose grandparent is broken', () => {
      provenance.root('s-root', botB, W1);
      provenance.child('s-child', 's-root', botA, W1);
      provenance.child('s-grandchild', 's-child', botA, W1);
      expect(
        refusal(() => resolver.resolveForSession('s-grandchild', W1)),
      ).toBe('DELEGATE_ADMISSION_REFUSED');
    });

    it('refuses a child whose parent bot was tombstoned', () => {
      provenance.root('s-root', botA, W1);
      provenance.child('s-child', 's-root', botA, W1);
      fixture.tombstoneOnSecondConnection(botA, 'keep');
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
      expect(admitSpy).not.toHaveBeenCalled();
    });

    it('maps a parent liveness failure to MEMORY_UNAVAILABLE', () => {
      provenance.root('s-root', botA, W1);
      provenance.child('s-child', 's-root', botA, W1);
      resolver = build({
        assertAvailable: () => undefined,
        isLive: () => {
          throw new Error('database is closed');
        },
      });
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'MEMORY_UNAVAILABLE',
      );
    });

    it('maps a parent lookup failure to MEMORY_UNAVAILABLE', () => {
      provenance.root('s-root', botA, W1);
      provenance.child('s-child', 's-root', botA, W1);
      provenance.failOn = 's-root';
      expect(refusal(() => resolver.resolveForSession('s-child', W1))).toBe(
        'MEMORY_UNAVAILABLE',
      );
    });

    it('refuses a parent cycle', () => {
      provenance.child('s-x', 's-y', botA, W1);
      provenance.child('s-y', 's-x', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-x', W1))).toBe(
        'DELEGATE_ADMISSION_REFUSED',
      );
    });

    it('refuses a chain deeper than the bound and admits one at the bound', () => {
      provenance.root('s-0', botA, W1);
      for (let i = 1; i <= MAX_DELEGATE_CHAIN_DEPTH + 1; i++) {
        provenance.child(`s-${i}`, `s-${i - 1}`, botA, W1);
      }
      expect(
        resolver.resolveForSession(`s-${MAX_DELEGATE_CHAIN_DEPTH}`, W1).kind,
      ).toBe('bot');
      expect(
        refusal(() =>
          resolver.resolveForSession(`s-${MAX_DELEGATE_CHAIN_DEPTH + 1}`, W1),
        ),
      ).toBe('DELEGATE_ADMISSION_REFUSED');
    });

    it('refuses a child whose cwd is outside the root', () => {
      provenance.root('s-root', botA, W1);
      provenance.child('s-child', 's-root', botA, W1);
      expect(refusal(() => resolver.resolveForSession('s-child', W2))).toBe(
        'ROOT_RULE_VIOLATION',
      );
    });
  });

  describe('captureQueueScope', () => {
    it('maps none to the ordinary scope', () => {
      const none: CaptureOwnerResolution = { kind: 'none' };
      expect(captureQueueScope(none)).toEqual({ kind: 'ordinary' });
    });
  });
});
