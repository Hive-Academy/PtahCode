import 'reflect-metadata';
import { BotDraftError, type BotDraftService } from '@ptah-extension/bots';
import {
  BOT_DRAFT_RPC_METHODS,
  type BotDraftView,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { runWithRpcSource } from '../../remote-access';
import { BotDraftsRpcHandlers } from './bot-drafts-rpc.handlers';

const DRAFT_ID = '11111111-1111-4111-8111-111111111111';
const BOT_ID = '22222222-2222-4222-8222-222222222222';
const HASH = 'a'.repeat(64);
const REMOTE_SOURCE = {
  kind: 'remote',
  deviceId: 'device-1',
  clientId: 'client-1',
} as const;
const DESKTOP_SOURCE = { kind: 'desktop', windowId: 1 } as const;

function sampleDraftInput() {
  return {
    name: 'PR Reviewer',
    description: 'Reviews pull requests.',
    whyBot: 'Remembers review style across days.',
    instructions: 'Check tests and security first.',
    scope: 'workspace' as const,
    runtime: { kind: 'default' as const },
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    memory: 'private' as const,
    approvalMode: 'ask' as const,
    triggerNotes: [],
  };
}

function sampleDraftView(): BotDraftView {
  return {
    draftId: DRAFT_ID,
    draftRevision: 1,
    proposedHash: HASH,
    status: 'pending-review',
    operation: 'create',
    surface: 'chat',
    workspaceLabel: 'repo',
    proposer: { sessionKind: 'top-level', sessionTitle: 'Chat 1' },
    proposed: sampleDraftInput(),
    changedFields: [],
    hints: [],
    hiddenCharacters: [],
    diagnostics: [],
    suggested: {},
    createdAt: 1000,
    updatedAt: 1000,
    expiresAt: 2000,
  };
}

function setup(folders: readonly string[] = ['/repo']) {
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  const service = {
    view: jest.fn<
      ReturnType<BotDraftService['view']>,
      Parameters<BotDraftService['view']>
    >(async () => sampleDraftView()),
    checkName: jest.fn<
      ReturnType<BotDraftService['checkName']>,
      Parameters<BotDraftService['checkName']>
    >(async () => ({ available: true })),
    accept: jest.fn<
      ReturnType<BotDraftService['accept']>,
      Parameters<BotDraftService['accept']>
    >(async () => ({
      status: 'created',
      botId: BOT_ID,
      revision: 1,
      enabled: false,
      replayed: false,
    })),
    reject: jest.fn<
      ReturnType<BotDraftService['reject']>,
      Parameters<BotDraftService['reject']>
    >(async () => ({ status: 'rejected' })),
    renew: jest.fn<
      ReturnType<BotDraftService['renew']>,
      Parameters<BotDraftService['renew']>
    >(async () => sampleDraftView()),
    enable: jest.fn<
      ReturnType<BotDraftService['enable']>,
      Parameters<BotDraftService['enable']>
    >(async () => ({
      botId: BOT_ID,
      revision: 2,
      enabled: true,
    })),
  };
  let currentFolders = [...folders];
  const getWorkspaceFolders = jest.fn(() => [...currentFolders]);
  const logger = { error: jest.fn() };
  const resolveService = jest.fn(() => service as unknown as BotDraftService);

  const registerMethod = jest.fn(
    (name: string, fn: (params: unknown) => Promise<unknown>) => {
      methods.set(name, fn);
    },
  );
  const handler = new BotDraftsRpcHandlers(
    { registerMethod },
    resolveService,
    { getWorkspaceFolders },
    logger,
  );
  handler.register();

  const call = (name: string, params: unknown) => {
    const fn = methods.get(name);
    if (!fn) throw new Error(`Method not registered: ${name}`);
    return fn(params);
  };

  return {
    handler,
    methods,
    registerMethod,
    service,
    resolveService,
    getWorkspaceFolders,
    setFolders: (next: readonly string[]) => {
      currentFolders = [...next];
    },
    logger,
    call,
  };
}

describe('BotDraftsRpcHandlers', () => {
  it('registers all six methods exactly once without resolving the service', () => {
    const { handler, methods, registerMethod, resolveService } = setup();
    handler.register();

    expect(registerMethod).toHaveBeenCalledTimes(6);
    expect([...methods.keys()]).toEqual([...BOT_DRAFT_RPC_METHODS]);
    expect(resolveService).not.toHaveBeenCalled();
  });

  it.each([
    [
      'bots:draft-accept',
      {
        operation: 'create',
        draftId: DRAFT_ID,
        draftRevision: 1,
        proposedHash: HASH,
        instructionsShown: true,
        confirmations: {},
        definition: sampleDraftInput(),
        enableAfterCreate: false,
      },
    ],
    ['bots:draft-get', { draftId: DRAFT_ID }],
    ['bots:draft-check-name', { draftId: DRAFT_ID, name: 'PR Reviewer' }],
    ['bots:draft-enable', { draftId: DRAFT_ID }],
    ['bots:draft-reject', { draftRevision: 1, draftId: DRAFT_ID }],
    ['bots:draft-renew', { draftId: DRAFT_ID }],
  ] as const)(
    'refuses remote and internal callers for %s with REMOTE_FORBIDDEN without calling the service',
    async (method, params) => {
      const { call, resolveService, service } = setup();

      await expect(
        runWithRpcSource(REMOTE_SOURCE, () => call(method, params)),
      ).rejects.toMatchObject({
        errorCode: 'REMOTE_FORBIDDEN',
      });

      await expect(call(method, params)).rejects.toMatchObject({
        errorCode: 'REMOTE_FORBIDDEN',
      });

      expect(resolveService).not.toHaveBeenCalled();
      expect(service.accept).not.toHaveBeenCalled();
      expect(service.enable).not.toHaveBeenCalled();
      expect(service.reject).not.toHaveBeenCalled();
      expect(service.renew).not.toHaveBeenCalled();
    },
  );

  it('serves read and check-name calls from a desktop window', async () => {
    const { call, service } = setup();

    await expect(
      runWithRpcSource(DESKTOP_SOURCE, () =>
        call('bots:draft-get', { draftId: DRAFT_ID }),
      ),
    ).resolves.toMatchObject({ draft: { draftId: DRAFT_ID } });
    await expect(
      runWithRpcSource(DESKTOP_SOURCE, () =>
        call('bots:draft-check-name', {
          draftId: DRAFT_ID,
          name: 'PR Reviewer',
        }),
      ),
    ).resolves.toEqual({ available: true });
    expect(service.view).toHaveBeenCalledTimes(1);
    expect(service.checkName).toHaveBeenCalledTimes(1);
  });

  it('reads viewer workspaceRoots from getWorkspaceFolders on each call', async () => {
    const { call, service, setFolders } = setup(['/repo-a']);

    const selection = {
      scope: 'workspace',
      skills: ['missing-skill'],
      runtime: { kind: 'default' },
      toolRequirements: { allow: [], deny: [] },
    };
    await runWithRpcSource(DESKTOP_SOURCE, () =>
      call('bots:draft-get', { draftId: DRAFT_ID, selection }),
    );
    expect(service.view).toHaveBeenLastCalledWith(
      DRAFT_ID,
      {
        workspaceRoots: ['/repo-a'],
      },
      selection,
    );

    setFolders(['/repo-b', '/repo-c']);
    await runWithRpcSource(DESKTOP_SOURCE, () =>
      call('bots:draft-reject', { draftRevision: 1, draftId: DRAFT_ID }),
    );
    expect(service.reject).toHaveBeenLastCalledWith(
      { draftRevision: 1, draftId: DRAFT_ID },
      { workspaceRoots: ['/repo-b', '/repo-c'] },
    );
  });

  it('propagates DESKTOP_CONTROL_ACTIVE as an RpcUserError code', async () => {
    const { call, service } = setup();
    service.accept.mockRejectedValueOnce(
      new BotDraftError('DESKTOP_CONTROL_ACTIVE'),
    );

    const err = await runWithRpcSource(DESKTOP_SOURCE, () =>
      call('bots:draft-accept', {
        operation: 'create',
        draftId: DRAFT_ID,
        draftRevision: 1,
        proposedHash: HASH,
        instructionsShown: true,
        confirmations: {},
        definition: sampleDraftInput(),
        enableAfterCreate: false,
      }),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect(err).toMatchObject({ errorCode: 'DESKTOP_CONTROL_ACTIVE' });
  });

  it('reports a draft limit on renew as DRAFT_LIMIT', async () => {
    const { call, service } = setup();
    service.renew.mockRejectedValueOnce(new BotDraftError('DRAFT_LIMIT'));

    const err = await runWithRpcSource(DESKTOP_SOURCE, () =>
      call('bots:draft-renew', { draftId: DRAFT_ID }),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect(err).toMatchObject({
      errorCode: 'DRAFT_LIMIT',
      message: 'Ask the user to review or reject the open drafts first.',
    });
  });

  it('rejects invalid params with INVALID_PARAMS without calling the service', async () => {
    const { call, resolveService } = setup();

    await expect(
      runWithRpcSource(DESKTOP_SOURCE, () =>
        call('bots:draft-reject', { draftId: 'not-a-uuid' }),
      ),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

    await expect(
      runWithRpcSource(DESKTOP_SOURCE, () =>
        call('bots:draft-get', { draftId: DRAFT_ID, extra: true }),
      ),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

    expect(resolveService).not.toHaveBeenCalled();
  });

  it('maps unknown errors to a generic PERSISTENCE_UNAVAILABLE message and logs details', async () => {
    const { call, service, logger } = setup();
    service.view.mockRejectedValueOnce(
      new Error('SQLITE_CANTOPEN /secret/host/path.db'),
    );

    const err = await runWithRpcSource(DESKTOP_SOURCE, () =>
      call('bots:draft-get', { draftId: DRAFT_ID }),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect(err).toMatchObject({
      errorCode: 'PERSISTENCE_UNAVAILABLE',
      message: 'Bot draft request failed.',
    });
    expect(logger.error).toHaveBeenCalledWith(
      '[RPC] Bot draft request failed',
      expect.any(Error),
    );
  });
});
