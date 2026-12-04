import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  MemoryOwnershipError,
  isAdmittedBotAccess,
  type BotMemoryAdmissionRequest,
  type MemoryOwnershipErrorCode,
} from '@ptah-extension/memory-contracts';
import {
  SqliteBotRepository,
  type BotLivenessReader,
} from '@ptah-extension/persistence-sqlite';
import type {
  BotDefinitionV2,
  BotMemoryScope,
  BotScope,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { BotMemoryAdmission } from './bot-memory-admission';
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
  overrides: Partial<BotDefinitionV2> = {},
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
    ...overrides,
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

function at(
  botId: string,
  runRoot: string,
  requested: BotMemoryAdmissionRequest['requested'] = { root: runRoot },
): BotMemoryAdmissionRequest {
  return { botId, runRoot, requested };
}

describe('BotMemoryAdmission (real fixture DB)', () => {
  let fixture: MemoryOwnershipFixture;
  let logger: ReturnType<typeof makeLogger>;
  let repo: SqliteBotRepository;
  let admission: BotMemoryAdmission;
  /** user scope, private memory */
  let botA: string;
  /** workspace scope W1, private memory */
  let botB: string;
  /** workspace scope W1, workspace memory W1 */
  let botC: string;
  /** user scope, workspace memory W1 */
  let botD: string;

  beforeEach(async () => {
    logger = makeLogger();
    fixture = await createMemoryOwnershipFixture({
      logger: logger as unknown as Logger,
      prefix: 'ptah-bot-admission-',
    });
    repo = new SqliteBotRepository(fixture.connection, logger);
    const save = (bot: BotDefinitionV2): string => {
      repo.save(bot, null);
      return bot.id;
    };
    botA = save(definition({ kind: 'user' }, { kind: 'private' }));
    botB = save(
      definition({ kind: 'workspace', workspaceRoot: W1 }, { kind: 'private' }),
    );
    botC = save(
      definition(
        { kind: 'workspace', workspaceRoot: W1 },
        { kind: 'workspace', workspaceRoot: W1 },
      ),
    );
    botD = save(
      definition({ kind: 'user' }, { kind: 'workspace', workspaceRoot: W1 }),
    );
    admission = new BotMemoryAdmission(
      repo,
      fixture.liveness,
      logger as unknown as Logger,
    );
  });

  afterEach(() => {
    fixture.close();
  });

  describe('admitted partitions', () => {
    it('admits A (user, private) at W1 and at W2 into its own partition', () => {
      const atW1 = admission.admit(at(botA, W1));
      const atW2 = admission.admit(at(botA, W2));
      expect(atW1.partition).toEqual({
        kind: 'owned',
        ownerBotId: botA,
        root: W1,
      });
      expect(atW2.partition).toEqual({
        kind: 'owned',
        ownerBotId: botA,
        root: W2,
      });
      expect(atW1.principalBotId).toBe(botA);
      expect(atW2.runRoot).toBe(W2);
    });

    it('admits B (workspace W1, private) at W1', () => {
      expect(admission.admit(at(botB, W1)).partition).toEqual({
        kind: 'owned',
        ownerBotId: botB,
        root: W1,
      });
    });

    it('admits C and D (workspace memory W1) at W1 with their own principal', () => {
      for (const bot of [botC, botD]) {
        const access = admission.admit(at(bot, W1));
        expect(access.partition).toEqual({ kind: 'workspace', root: W1 });
        expect(access.principalBotId).toBe(bot);
        expect(access.runRoot).toBe(W1);
      }
    });

    it('returns a frozen, branded access that a copy does not carry', () => {
      const access = admission.admit(at(botA, W1));
      expect(Object.isFrozen(access)).toBe(true);
      expect(Object.isFrozen(access.partition)).toBe(true);
      expect(isAdmittedBotAccess(access)).toBe(true);
      expect(isAdmittedBotAccess({ ...access })).toBe(false);
    });

    it('admits an archived bot (archived bots stay live)', () => {
      const archived = definition(
        { kind: 'user' },
        { kind: 'private' },
        { archivedAt: 2000 },
      );
      repo.save(archived, null);
      expect(admission.admit(at(archived.id, W1)).partition).toEqual({
        kind: 'owned',
        ownerBotId: archived.id,
        root: W1,
      });
    });
  });

  describe('root-rule probes', () => {
    it.each([
      ['omitted root', {}],
      ['NULL-only root', { root: null }],
      ['global:true', { root: W1, global: true }],
      ['global:true without root', { global: true }],
    ])('refuses A and B with %s', (_label, requested) => {
      for (const bot of [botA, botB]) {
        expect(refusal(() => admission.admit(at(bot, W1, requested)))).toBe(
          'ROOT_RULE_VIOLATION',
        );
      }
    });

    it('refuses A when the requested root W2 differs from the run root W1', () => {
      expect(refusal(() => admission.admit(at(botA, W1, { root: W2 })))).toBe(
        'ROOT_RULE_VIOLATION',
      );
    });

    it('refuses B (workspace scope W1) at W2', () => {
      expect(refusal(() => admission.admit(at(botB, W2)))).toBe(
        'ROOT_RULE_VIOLATION',
      );
    });

    it('refuses C and D (workspace memory W1) at W2', () => {
      expect(refusal(() => admission.admit(at(botC, W2)))).toBe(
        'ROOT_RULE_VIOLATION',
      );
      expect(refusal(() => admission.admit(at(botD, W2)))).toBe(
        'ROOT_RULE_VIOLATION',
      );
    });

    it('refuses a non-canonical spelling of the run root', () => {
      expect(
        refusal(() => admission.admit(at(botA, W1, { root: `${W1}/` }))),
      ).toBe('ROOT_RULE_VIOLATION');
    });

    it.each([
      ['empty', ''],
      ['blank', '   '],
    ])('refuses an %s run root', (_label, runRoot) => {
      expect(
        refusal(() => admission.admit(at(botA, runRoot, { root: runRoot }))),
      ).toBe('ROOT_RULE_VIOLATION');
    });

    it('refuses a missing requested object', () => {
      const request = {
        botId: botA,
        runRoot: W1,
      } as unknown as BotMemoryAdmissionRequest;
      expect(refusal(() => admission.admit(request))).toBe(
        'ROOT_RULE_VIOLATION',
      );
    });
  });

  describe('owner refusals', () => {
    it.each([
      ['empty', ''],
      ['blank', '  '],
    ])('refuses an %s bot id with OWNER_CONTEXT_MISSING', (_label, botId) => {
      expect(refusal(() => admission.admit(at(botId, W1)))).toBe(
        'OWNER_CONTEXT_MISSING',
      );
    });

    it('refuses an unknown bot with OWNER_NOT_LIVE', () => {
      expect(refusal(() => admission.admit(at(randomUUID(), W1)))).toBe(
        'OWNER_NOT_LIVE',
      );
    });

    it('refuses an id that cannot name a bot with OWNER_NOT_LIVE', () => {
      expect(refusal(() => admission.admit(at('not-a-bot', W1)))).toBe(
        'OWNER_NOT_LIVE',
      );
    });

    it('refuses a live bot without a readable definition', () => {
      const raw = randomUUID();
      fixture.seedBot(raw);
      expect(refusal(() => admission.admit(at(raw, W1)))).toBe(
        'OWNER_CONTEXT_MISSING',
      );
    });

    it('refuses a bot tombstoned on the second connection between two admits', () => {
      expect(admission.admit(at(botA, W1)).principalBotId).toBe(botA);
      fixture.tombstoneOnSecondConnection(botA, 'keep');
      expect(refusal(() => admission.admit(at(botA, W1)))).toBe(
        'OWNER_NOT_LIVE',
      );
      // Other bots are unaffected.
      expect(admission.admit(at(botB, W1)).principalBotId).toBe(botB);
    });
  });

  describe('availability gate', () => {
    it('refuses with MEMORY_UNAVAILABLE before any lookup while registration is incomplete', () => {
      const lookup = jest.spyOn(repo, 'findLiveById');
      fixture.gate.registrationComplete = false;
      expect(refusal(() => admission.admit(at(botA, W1)))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(refusal(() => admission.admit(at('', W1)))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(lookup).not.toHaveBeenCalled();
      fixture.gate.registrationComplete = true;
      expect(admission.admit(at(botA, W1)).principalBotId).toBe(botA);
    });

    it('maps an unexpected lookup failure to MEMORY_UNAVAILABLE and logs it', () => {
      const failure = new Error('disk I/O error');
      const broken: BotLivenessReader = {
        findLiveById: () => {
          throw failure;
        },
      };
      const failing = new BotMemoryAdmission(
        broken,
        fixture.liveness,
        logger as unknown as Logger,
      );
      expect(refusal(() => failing.admit(at(botA, W1)))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(logger.error).toHaveBeenCalledWith(
        '[BotMemoryAdmission] bot lookup failed',
        failure,
      );
    });
  });
});
