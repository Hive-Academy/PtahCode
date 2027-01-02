import { container, type DependencyContainer } from 'tsyringe';
import {
  BotRepositoryError,
  PERSISTENCE_TOKENS,
  type BotRepository,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import { type BotScope, type BotDefinition } from '@ptah-extension/shared';
import {
  BotApplicationService,
  type BotRetentionParticipant,
} from './bot-application.service';
import { BotConversationService } from './bot-conversation.service';
import { BotDelegationService } from './bot-delegation.service';
import {
  BOTS_TOKENS,
  type BotCatalogPort,
  type BotDelegationCallerPort,
  type BotSessionHostPort,
  type BotSourceReaderPort,
  type BotWorkspaceAuthorizationPort,
} from './bot-ports';
import { registerBotsServices } from './register-bots-services';

const ROOT = 'C:\\Project';
const OTHER_ROOT = 'C:\\Other';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const catalog: BotCatalogPort = {
  read: async () => ({
    status: 'available',
    mainProviders: [],
    lanes: [],
    skills: [],
    toolIds: [],
    diagnostics: [],
  }),
};
const sourceReader: BotSourceReaderPort = {
  read: async () => ({ items: [], diagnostics: [] }),
};
const workspaceAuthorization: BotWorkspaceAuthorizationPort = {
  authorize: async (root) => {
    if (root.toLowerCase() === ROOT.toLowerCase()) return ROOT;
    if (root.toLowerCase() === OTHER_ROOT.toLowerCase()) return OTHER_ROOT;
    throw new Error('Not open.');
  },
};
function fakeRepository(): BotRepository {
  return {
    list: () => [],
    get: () => null,
    revisions: () => [],
    save: (definition: BotDefinition) => ({ changed: true, definition }),
    delete: () => ({ revisionsRemoved: 0, imagesRemoved: 0 }),
    stageAvatar: () => {
      throw new Error('Unexpected avatar staging.');
    },
    readAvatar: () => null,
  };
}
function bindPorts(
  child: DependencyContainer,
  repository: BotRepository,
): void {
  child.registerInstance(PERSISTENCE_TOKENS.BOT_REPOSITORY, repository);
  child.registerInstance(BOTS_TOKENS.SOURCE_READER, sourceReader);
  child.registerInstance(BOTS_TOKENS.CATALOG, catalog);
  child.registerInstance(
    BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
    workspaceAuthorization,
  );
}

describe('registerBotsServices', () => {
  it('does not resolve any dependency while registering, including throwing factories', () => {
    const child = container.createChildContainer();
    const resolve = jest.fn(() => {
      throw new Error('Resolved too early.');
    });
    for (const token of [
      PERSISTENCE_TOKENS.BOT_REPOSITORY,
      BOTS_TOKENS.SOURCE_READER,
      BOTS_TOKENS.CATALOG,
      BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
    ])
      child.register(token, { useFactory: resolve });
    expect(() => registerBotsServices(child)).not.toThrow();
    expect(resolve).not.toHaveBeenCalled();
    expect(child.isRegistered(BOTS_TOKENS.APPLICATION)).toBe(true);
  });
  it('resolves one cached application from typed port fakes', () => {
    const child = container.createChildContainer();
    const repository = fakeRepository();
    const save = jest.spyOn(repository, 'save');
    bindPorts(child, repository);
    registerBotsServices(child);
    const first = child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
    expect(first).toBeInstanceOf(BotApplicationService);
    expect(child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION)).toBe(
      first,
    );
    expect(save).not.toHaveBeenCalled();
  });
  it('defers an unbound repository failure until application resolution', () => {
    const child = container.createChildContainer();
    expect(child.isRegistered(PERSISTENCE_TOKENS.BOT_REPOSITORY, true)).toBe(
      false,
    );
    expect(() =>
      registerBotsServices(child, {
        catalog,
        sourceReader,
        workspaceAuthorization,
      }),
    ).not.toThrow();
    expect(() => child.resolve(BOTS_TOKENS.APPLICATION)).toThrow();
  });
  it('defaults omitted create scope to authorized spelling and preserves explicit scopes', async () => {
    const child = container.createChildContainer();
    const repository = fakeRepository();
    const save = jest.spyOn(repository, 'save');
    bindPorts(child, repository);
    registerBotsServices(child, { newId: () => ID });
    const service = child.resolve<BotApplicationService>(
      BOTS_TOKENS.APPLICATION,
    );
    const definition = { name: 'Scope test', instructions: 'Text' };
    const implicit = await service.create({ definition }, ROOT.toLowerCase());
    expect(implicit.record.scope).toEqual({
      kind: 'workspace',
      workspaceRoot: ROOT,
    });
    const userScope: BotScope = { kind: 'user' };
    expect(
      (
        await service.create(
          { definition: { ...definition, scope: userScope } },
          ROOT,
        )
      ).record.scope,
    ).toEqual(userScope);
    const explicitScope: BotScope = {
      kind: 'workspace',
      workspaceRoot: OTHER_ROOT.toLowerCase(),
    };
    expect(
      (
        await service.create(
          { definition: { ...definition, scope: explicitScope } },
          ROOT,
        )
      ).record.scope,
    ).toEqual({ kind: 'workspace', workspaceRoot: OTHER_ROOT });
    expect(save.mock.calls.map(([record]) => record.scope)).toEqual([
      { kind: 'workspace', workspaceRoot: ROOT },
      userScope,
      { kind: 'workspace', workspaceRoot: OTHER_ROOT },
    ]);
  });
  it.each([
    ['conflict', 'BOT_REVISION_CONFLICT'],
    ['scope-denied', 'UNAUTHORIZED_WORKSPACE'],
    ['not-found', 'BOT_NOT_FOUND'],
    ['invalid', 'INVALID_PARAMS'],
    ['quota', 'INVALID_PARAMS'],
  ] as const)(
    'maps repository %s to %s without retry',
    async (code, expectedCode) => {
      const repository = fakeRepository();
      const save = jest.spyOn(repository, 'save').mockImplementation(() => {
        throw new BotRepositoryError(code, 'private storage failure');
      });
      const child = container.createChildContainer();
      registerBotsServices(child, {
        repository,
        catalog,
        sourceReader,
        workspaceAuthorization,
      });
      const service = child.resolve<BotApplicationService>(
        BOTS_TOKENS.APPLICATION,
      );
      await expect(
        service.create({
          definition: {
            name: 'Refusal',
            instructions: 'Text',
            scope: { kind: 'user' },
          },
        }),
      ).rejects.toMatchObject({
        code: expectedCode,
        message: 'Bot storage refused the operation.',
      });
      expect(save).toHaveBeenCalledTimes(1);
    },
  );
  describe('retention participants', () => {
    function storingRepository() {
      const rows = new Map<string, BotDefinition>();
      const repository: BotRepository = {
        ...fakeRepository(),
        get: (id) => {
          const definition = rows.get(id);
          return definition
            ? { raw: definition, definition, diagnostics: [] }
            : null;
        },
        save: (definition: BotDefinition) => {
          rows.set(definition.id, definition);
          return { changed: true, definition };
        },
        delete: (id, _scope, _revision, retention, hooks = []) => {
          for (const hook of hooks) hook(id, retention);
          rows.delete(id);
          return { revisionsRemoved: 0, imagesRemoved: 0 };
        },
      };
      return repository;
    }
    const memoryParticipant = (): BotRetentionParticipant => ({
      ownsMemory: true,
      inspect: () => ({
        memory: 2,
        history: 0,
        activeWork: false,
        supported: true,
      }),
      applyInTransaction: jest.fn(() => ({ memoryRemoved: 2 })),
    });
    async function deleteOnce(child: DependencyContainer) {
      registerBotsServices(child, { newId: () => ID });
      const service = child.resolve<BotApplicationService>(
        BOTS_TOKENS.APPLICATION,
      );
      await service.create({
        definition: {
          name: 'Delete',
          instructions: 'Text',
          scope: { kind: 'user' },
        },
      });
      return service.delete({
        id: ID,
        expectedRevision: 1,
        retention: { memory: 'purge', history: 'keep' },
      });
    }

    it('resolves participants lazily from the token', () => {
      const child = container.createChildContainer();
      const factory = jest.fn(() => memoryParticipant());
      child.register(BOTS_TOKENS.RETENTION_PARTICIPANT, {
        useFactory: factory,
      });
      bindPorts(child, fakeRepository());
      registerBotsServices(child);
      expect(factory).not.toHaveBeenCalled();
      child.resolve(BOTS_TOKENS.APPLICATION);
      expect(factory).toHaveBeenCalledTimes(1);
    });
    it('refuses delete with BOT_RETENTION_UNAVAILABLE when no participant is registered', async () => {
      const child = container.createChildContainer();
      const repository = storingRepository();
      const remove = jest.spyOn(repository, 'delete');
      bindPorts(child, repository);
      await expect(deleteOnce(child)).rejects.toMatchObject({
        code: 'BOT_RETENTION_UNAVAILABLE',
      });
      expect(remove).not.toHaveBeenCalled();
    });
    it('runs the registered memory participant inside delete', async () => {
      const child = container.createChildContainer();
      const participant = memoryParticipant();
      child.registerInstance(BOTS_TOKENS.RETENTION_PARTICIPANT, participant);
      bindPorts(child, storingRepository());
      await expect(deleteOnce(child)).resolves.toMatchObject({
        removed: { memory: 2 },
      });
      expect(participant.applyInTransaction).toHaveBeenCalledWith(ID, {
        memory: 'purge',
        history: 'keep',
      });
    });
    it('refuses when the registered memory participants include an unsupported one', async () => {
      const child = container.createChildContainer();
      child.registerInstance(
        BOTS_TOKENS.RETENTION_PARTICIPANT,
        memoryParticipant(),
      );
      child.registerInstance(BOTS_TOKENS.RETENTION_PARTICIPANT, {
        ...memoryParticipant(),
        inspect: () => ({
          memory: 0,
          history: 0,
          activeWork: false,
          supported: false,
        }),
      });
      bindPorts(child, storingRepository());
      await expect(deleteOnce(child)).rejects.toMatchObject({
        code: 'BOT_RETENTION_UNAVAILABLE',
      });
    });
  });
  it('maps unknown repository failures to dependency unavailability', async () => {
    const repository = fakeRepository();
    jest.spyOn(repository, 'save').mockImplementation(() => {
      throw new Error('private details');
    });
    const child = container.createChildContainer();
    registerBotsServices(child, {
      repository,
      catalog,
      sourceReader,
      workspaceAuthorization,
    });
    await expect(
      child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION).create({
        definition: {
          name: 'Refusal',
          instructions: 'Text',
          scope: { kind: 'user' },
        },
      }),
    ).rejects.toMatchObject({
      code: 'PERSISTENCE_UNAVAILABLE',
      message: 'Bot storage is unavailable.',
    });
  });

  it('registers BOTS_TOKENS.CONVERSATION lazily and wires BotRunRetentionParticipant when BOT_RUN_REPOSITORY is bound', async () => {
    const child = container.createChildContainer();
    const repository = fakeRepository();
    const runRepository = {
      countRuns: jest.fn(() => ({ total: 2, active: 0, rollingOver: 0 })),
      purgeInTransaction: jest.fn(() => ({
        runsRemoved: 2,
        linksRemoved: 1,
        conversationsRemoved: 1,
      })),
    } as unknown as BotRunRepository;
    const sessionHost: BotSessionHostPort = {
      resolve: async () => ({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: [],
      }),
      start: async () => ({ started: true }),
      send: async () => ({ sent: true }),
      retireForRevision: async () => undefined,
      interruptTurn: async () => true,
      end: async () => undefined,
      contextUsage: () => null,
      summarize: async () => ({ ok: true, text: 'summary' }),
      subscribe: () => () => undefined,
    };
    const memoryOwner: BotRetentionParticipant = {
      ownsMemory: true,
      inspect: () => ({
        memory: 0,
        history: 0,
        activeWork: false,
        supported: true,
      }),
      applyInTransaction: () => ({ memoryRemoved: 0 }),
    };

    bindPorts(child, repository);
    child.registerInstance(
      PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
      runRepository,
    );
    child.registerInstance(BOTS_TOKENS.SESSION_HOST, sessionHost);
    child.registerInstance(BOTS_TOKENS.RETENTION_PARTICIPANT, memoryOwner);

    registerBotsServices(child, { newId: () => ID });
    expect(child.isRegistered(BOTS_TOKENS.CONVERSATION)).toBe(true);
    expect(runRepository.countRuns).not.toHaveBeenCalled();

    const conversation = child.resolve<BotConversationService>(
      BOTS_TOKENS.CONVERSATION,
    );
    expect(conversation).toBeInstanceOf(BotConversationService);
    expect(child.resolve(BOTS_TOKENS.CONVERSATION)).toBe(conversation);
    conversation.dispose();

    const app = child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
    const rows = new Map<string, BotDefinition>();
    repository.get = (id) => {
      const def = rows.get(id);
      return def ? { raw: def, definition: def, diagnostics: [] } : null;
    };
    repository.save = (def) => {
      rows.set(def.id, def);
      return { changed: true, definition: def };
    };
    repository.delete = (id, _scope, _rev, retention, hooks = []) => {
      for (const hook of hooks) hook(id, retention);
      rows.delete(id);
      return { revisionsRemoved: 1, imagesRemoved: 0 };
    };
    await app.create({
      definition: {
        name: 'Wired',
        instructions: 'Text',
        scope: { kind: 'user' },
      },
    });
    const deleted = await app.delete({
      id: ID,
      expectedRevision: 1,
      retention: { memory: 'keep', history: 'purge' },
    });
    expect(deleted.removed.history).toBe(3);
    expect(runRepository.purgeInTransaction).toHaveBeenCalledWith(ID, {
      memory: 'keep',
      history: 'purge',
    });
  });

  it('reports executionAvailable only when conversation, session host, and BOT_RUN_REPOSITORY are registered', async () => {
    const child = container.createChildContainer();
    const repository = fakeRepository();
    const rows = new Map<string, BotDefinition>();
    repository.list = (scope) =>
      [...rows.values()]
        .filter((def) => JSON.stringify(def.scope) === JSON.stringify(scope))
        .map((def) => ({ raw: def, definition: def, diagnostics: [] }));
    repository.get = (id, scope) => {
      const def = rows.get(id);
      return def && JSON.stringify(def.scope) === JSON.stringify(scope)
        ? { raw: def, definition: def, diagnostics: [] }
        : null;
    };
    repository.save = (def) => {
      rows.set(def.id, def);
      return { changed: true, definition: def };
    };
    bindPorts(child, repository);
    registerBotsServices(child, { newId: () => ID });

    const app = child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
    await app.create({
      definition: {
        name: 'Readiness',
        instructions: 'Text',
        scope: { kind: 'user' },
      },
    });
    expect((await app.list({ workspaceRoot: ROOT })).executionAvailable).toBe(
      false,
    );
    expect((await app.get({ id: ID }, [ROOT])).executionAvailable).toBe(false);

    const resolveSpy = jest.spyOn(child, 'resolve');
    const sessionHost = {
      resolve: jest.fn(),
      start: jest.fn(),
      send: jest.fn(),
      retireForRevision: jest.fn(),
      interruptTurn: jest.fn(),
      end: jest.fn(),
      contextUsage: jest.fn(),
      summarize: jest.fn(),
      subscribe: jest.fn(() => () => undefined),
    } as unknown as BotSessionHostPort;
    child.registerInstance(BOTS_TOKENS.SESSION_HOST, sessionHost);
    expect((await app.list({ workspaceRoot: ROOT })).executionAvailable).toBe(
      false,
    );

    child.registerInstance(
      PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
      {} as BotRunRepository,
    );
    expect((await app.list({ workspaceRoot: ROOT })).executionAvailable).toBe(
      true,
    );
    expect((await app.get({ id: ID }, [ROOT])).executionAvailable).toBe(true);
    expect(app.isExecutionAvailable()).toBe(true);
    expect(resolveSpy).not.toHaveBeenCalledWith(BOTS_TOKENS.CONVERSATION);
    expect(resolveSpy).not.toHaveBeenCalledWith(BOTS_TOKENS.SESSION_HOST);
  });

  it('honors an explicit executionAvailable=false override in list/get and isExecutionAvailable while keeping conversation resolvable', async () => {
    const child = container.createChildContainer();
    const repository = fakeRepository();
    const rows = new Map<string, BotDefinition>();
    repository.list = (scope) =>
      [...rows.values()]
        .filter((def) => JSON.stringify(def.scope) === JSON.stringify(scope))
        .map((def) => ({ raw: def, definition: def, diagnostics: [] }));
    repository.get = (id, scope) => {
      const def = rows.get(id);
      return def && JSON.stringify(def.scope) === JSON.stringify(scope)
        ? { raw: def, definition: def, diagnostics: [] }
        : null;
    };
    repository.save = (def) => {
      rows.set(def.id, def);
      return { changed: true, definition: def };
    };
    const sessionHost = {
      resolve: jest.fn(),
      start: jest.fn(),
      send: jest.fn(),
      retireForRevision: jest.fn(),
      interruptTurn: jest.fn(),
      end: jest.fn(),
      contextUsage: jest.fn(),
      summarize: jest.fn(),
      subscribe: jest.fn(() => () => undefined),
    } as unknown as BotSessionHostPort;
    bindPorts(child, repository);
    child.registerInstance(BOTS_TOKENS.SESSION_HOST, sessionHost);
    child.registerInstance(
      PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
      {} as BotRunRepository,
    );

    registerBotsServices(child, {
      newId: () => ID,
      executionAvailable: false,
    });

    const app = child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
    await app.create({
      definition: {
        name: 'Disabled Execution',
        instructions: 'Text',
        scope: { kind: 'user' },
      },
    });
    expect(app.isExecutionAvailable()).toBe(false);
    expect((await app.list({ workspaceRoot: ROOT })).executionAvailable).toBe(
      false,
    );
    expect((await app.get({ id: ID }, [ROOT])).executionAvailable).toBe(false);

    const conversation = child.resolve<BotConversationService>(
      BOTS_TOKENS.CONVERSATION,
    );
    expect(conversation).toBeInstanceOf(BotConversationService);
    conversation.dispose();
  });

  it('registers the delegation service over the shared conversation service', async () => {
    const child = container.createChildContainer();
    bindPorts(child, fakeRepository());
    const runRepository = {
      listUnsettledRuns: () => [],
      listActiveRollovers: () => [],
      listOrphanedDelegationQueues: () => [],
      listPendingSteerRuns: () => [],
    } as unknown as BotRunRepository;
    registerBotsServices(child, {
      runRepository,
      sessionHost: {
        subscribe: () => () => undefined,
      } as unknown as BotSessionHostPort,
    });
    const caller: BotDelegationCallerPort = {
      resolveCaller: () => ({
        ok: false,
        code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
        reason: 'No session.',
      }),
    };
    child.registerInstance(BOTS_TOKENS.DELEGATION_CALLER, caller);

    const delegation = child.resolve<BotDelegationService>(
      BOTS_TOKENS.DELEGATION,
    );

    expect(delegation).toBeInstanceOf(BotDelegationService);
    expect(child.resolve(BOTS_TOKENS.DELEGATION)).toBe(delegation);
    await expect(delegation.stopDelegationsOfCaller('none')).resolves.toEqual({
      stoppedRuns: 0,
      failedConversationIds: [],
    });
    child.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION).dispose();
    // The disposed conversation service is the one the delegation service uses.
    await expect(
      delegation.stopDelegationsOfCaller('none'),
    ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });
  });

  it('passes onConversationChanged to the conversation service', async () => {
    const child = container.createChildContainer();
    const repository = fakeRepository();
    const conversationId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const snapshot = {
      conversation: {
        id: conversationId,
        botId: ID,
        workspaceRoot: ROOT,
        rolloverToken: null,
        rolloverStartedAt: null,
        rolloverOwnerPid: null,
        rolloverOwnerStartedAt: null,
        lastRolloverFailure: null,
        createdAt: 1,
        updatedAt: 1,
      },
      activeLink: null,
      candidateLink: null,
      activeRun: null,
      queued: [],
    };
    const runRepository = {
      listUnsettledRuns: () => [],
      listActiveRollovers: () => [],
      listOrphanedDelegationQueues: () => [],
      listPendingSteerRuns: () => [],
      openConversation: jest.fn(() => snapshot),
      findConversation: () => snapshot,
      findConversationById: () => snapshot,
      withdrawQueuedRun: () => ({ withdrawn: false, run: null }),
    } as unknown as BotRunRepository;
    const sessionHost = {
      contextUsage: () => null,
      subscribe: () => () => undefined,
    } as unknown as BotSessionHostPort;
    bindPorts(child, repository);
    const rows = new Map<string, BotDefinition>();
    repository.get = (id, botScope) => {
      const def = botScope.kind === 'user' ? rows.get(id) : undefined;
      return def ? { raw: def, definition: def, diagnostics: [] } : null;
    };
    repository.save = (def) => {
      rows.set(def.id, def);
      return { changed: true, definition: def };
    };
    const onConversationChanged = jest.fn();
    registerBotsServices(child, {
      newId: () => ID,
      runRepository,
      sessionHost,
      onConversationChanged,
    });
    const app = child.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
    await app.create({
      definition: {
        name: 'Pushed',
        instructions: 'Text',
        scope: { kind: 'user' },
      },
    });
    const service = child.resolve<BotConversationService>(
      BOTS_TOKENS.CONVERSATION,
    );
    try {
      await service.withdraw({
        botId: ID,
        workspaceRoot: ROOT,
        runId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(onConversationChanged).toHaveBeenCalledWith(
        expect.objectContaining({ id: conversationId, botId: ID }),
      );
    } finally {
      service.dispose();
    }
  });
});
