import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ClaudeRpcService,
  MESSAGE_HANDLERS,
  RpcResult,
  VSCodeService,
  type WebviewConfig,
} from '@ptah-extension/core';
import {
  BOT_DRAFT_CHANGED_MESSAGE,
  type BotDraftAcceptParams,
  type BotDraftAcceptResult,
  type BotDraftView,
} from '@ptah-extension/shared';
import {
  BotDraftClient,
  provideBotDraftClientMessageHandler,
} from './bot-draft.client';

const DRAFT_ID = '11111111-1111-4111-8111-111111111111';
const BOT_ID = '22222222-2222-4222-8222-222222222222';
const HASH = 'a'.repeat(64);

function sampleDraft(overrides: Partial<BotDraftView> = {}): BotDraftView {
  return {
    draftId: DRAFT_ID,
    draftRevision: 1,
    proposedHash: HASH,
    status: 'pending-review',
    operation: 'create',
    surface: 'chat',
    workspaceLabel: 'acme-shop',
    proposer: { sessionKind: 'top-level', sessionTitle: null },
    proposed: {
      name: 'PR Reviewer',
      description: 'Reviews pull requests.',
      whyBot: 'You open it repeatedly on different days.',
      instructions: 'Line 1\nLine 2',
      scope: 'workspace',
      runtime: { kind: 'default' },
      skills: [],
      toolRequirements: { allow: ['Read'], deny: ['Bash'] },
      memory: 'private',
      approvalMode: 'ask',
      triggerNotes: [],
    },
    changedFields: [],
    hints: [],
    hiddenCharacters: [],
    diagnostics: [],
    suggested: {},
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    expiresAt: 1_700_259_200_000,
    ...overrides,
  };
}

describe('BotDraftClient', () => {
  let client: BotDraftClient;
  let rpcMock: { call: jest.Mock };
  let configSignal: WritableSignal<Partial<WebviewConfig>>;
  let isRemoteClient: boolean;
  let isAvailableRemotelyMock: jest.Mock;

  beforeEach(() => {
    rpcMock = {
      call: jest.fn(),
    };
    configSignal = signal<Partial<WebviewConfig>>({
      workspaceRoot: '/work/acme-shop',
      isElectron: true,
      isRemoteClient: false,
    });
    isRemoteClient = false;
    isAvailableRemotelyMock = jest.fn(
      () => configSignal().isRemoteClient !== true && !isRemoteClient,
    );

    TestBed.configureTestingModule({
      providers: [
        BotDraftClient,
        provideBotDraftClientMessageHandler(),
        { provide: ClaudeRpcService, useValue: rpcMock },
        {
          provide: VSCodeService,
          useValue: {
            config: configSignal,
            get isRemoteClient() {
              return isRemoteClient;
            },
            isAvailableRemotely: isAvailableRemotelyMock,
          },
        },
      ],
    });
    client = TestBed.inject(BotDraftClient);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('registers itself as a MESSAGE_HANDLERS entry for bots:draft-changed', () => {
    const handlers = TestBed.inject(MESSAGE_HANDLERS);
    expect(handlers).toContain(client);
    expect(client.handledMessageTypes).toEqual([BOT_DRAFT_CHANGED_MESSAGE]);
  });

  it('loads and caches a draft via bots:draft-get', async () => {
    const draft = sampleDraft();
    rpcMock.call.mockResolvedValue(new RpcResult(true, { draft }));

    const result = await client.get(DRAFT_ID);

    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-get', {
      draftId: DRAFT_ID,
    });
    expect(result.isSuccess()).toBe(true);
    expect(client.draftFor(DRAFT_ID)()).toEqual(draft);
  });

  it('checks name availability via bots:draft-check-name', async () => {
    rpcMock.call.mockResolvedValue(
      new RpcResult(true, { available: false, conflictBotId: BOT_ID }),
    );

    const result = await client.checkName(DRAFT_ID, 'PR Reviewer');

    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-check-name', {
      draftId: DRAFT_ID,
      name: 'PR Reviewer',
    });
    expect(result.isSuccess()).toBe(true);
    if (result.isSuccess()) {
      expect(result.data).toEqual({ available: false, conflictBotId: BOT_ID });
    }
  });

  it('accepts a draft via bots:draft-accept and updates cached status', async () => {
    const draft = sampleDraft();
    rpcMock.call
      .mockResolvedValueOnce(new RpcResult(true, { draft }))
      .mockResolvedValueOnce(
        new RpcResult<BotDraftAcceptResult>(true, {
          status: 'created',
          botId: BOT_ID,
          revision: 1,
          enabled: false,
          replayed: false,
        }),
      );

    await client.get(DRAFT_ID);
    const params: BotDraftAcceptParams = {
      operation: 'create',
      draftId: DRAFT_ID,
      draftRevision: 1,
      proposedHash: HASH,
      instructionsShown: true,
      confirmations: {},
      definition: draft.proposed,
      enableAfterCreate: false,
    };
    const result = await client.accept(params);

    expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-accept', params, {
      timeout: 90_000,
    });
    expect(result.isSuccess()).toBe(true);
    expect(client.draftFor(DRAFT_ID)()?.status).toBe('created');
    expect(client.draftFor(DRAFT_ID)()?.result).toEqual({
      name: draft.proposed.name,
      scope: draft.proposed.scope,
      botId: BOT_ID,
      revision: 1,
      enabled: false,
    });
  });

  it('shows the saved name when the accept is a replay', async () => {
    const draft = sampleDraft();
    const accepted: BotDraftAcceptResult = {
      status: 'created',
      botId: BOT_ID,
      revision: 1,
      enabled: false,
      replayed: true,
    };
    const saved = {
      name: 'Saved name',
      scope: draft.proposed.scope,
      botId: BOT_ID,
      revision: 2,
      enabled: true,
    };
    rpcMock.call
      .mockResolvedValueOnce(new RpcResult(true, { draft }))
      .mockResolvedValueOnce(new RpcResult(true, accepted))
      .mockResolvedValueOnce(
        new RpcResult(true, {
          draft: { ...draft, status: 'created' as const, result: saved },
        }),
      )
      .mockResolvedValueOnce(new RpcResult(true, accepted))
      .mockResolvedValueOnce(new RpcResult(false, undefined, 'offline'));
    const params: BotDraftAcceptParams = {
      operation: 'create',
      draftId: DRAFT_ID,
      draftRevision: 1,
      proposedHash: HASH,
      instructionsShown: true,
      confirmations: {},
      definition: { ...draft.proposed, name: 'Second name' },
      enableAfterCreate: false,
    };

    await client.get(DRAFT_ID);
    await client.accept(params);
    expect(client.draftFor(DRAFT_ID)()?.result).toEqual(saved);
    // The replay holds revision 1 and no scope. A failed reload keeps all
    // that is already known.
    await client.accept(params);
    expect(rpcMock.call).toHaveBeenCalledTimes(5);
    expect(client.draftFor(DRAFT_ID)()?.result).toEqual(saved);
  });

  it('shows the saved name of a first replay when the reload fails', async () => {
    const draft = sampleDraft();
    rpcMock.call
      .mockResolvedValueOnce(new RpcResult(true, { draft }))
      .mockResolvedValueOnce(
        new RpcResult(true, {
          status: 'created',
          botId: BOT_ID,
          revision: 1,
          enabled: false,
          scope: 'workspace',
          replayed: true,
          name: 'First name',
        }),
      )
      .mockResolvedValueOnce(new RpcResult(false, undefined, 'offline'));

    await client.get(DRAFT_ID);
    await client.accept({
      operation: 'create',
      draftId: DRAFT_ID,
      draftRevision: 1,
      proposedHash: HASH,
      instructionsShown: true,
      confirmations: {},
      definition: { ...draft.proposed, name: 'Second name' },
      enableAfterCreate: false,
    });

    expect(client.draftFor(DRAFT_ID)()).toMatchObject({
      status: 'created',
      result: { name: 'First name', scope: 'workspace', enabled: false },
    });
  });

  it('shows a deleted bot as off and ignores a late read of it', async () => {
    const read = (result: BotDraftView['result']) =>
      new RpcResult(true, {
        draft: sampleDraft({ status: 'created', result }),
      });
    const on = { botId: BOT_ID, revision: 2, enabled: true };
    const removed = {
      botId: BOT_ID,
      revision: 1,
      enabled: false,
      removed: true as const,
    };
    rpcMock.call
      .mockResolvedValueOnce(read(on))
      .mockResolvedValueOnce(read(removed))
      .mockResolvedValueOnce(read(on));

    await client.get(DRAFT_ID);
    await client.get(DRAFT_ID);
    expect(client.draftFor(DRAFT_ID)()?.result).toEqual(removed);
    await client.get(DRAFT_ID);
    expect(client.draftFor(DRAFT_ID)()?.result).toEqual(removed);
  });

  it('rejects a draft via bots:draft-reject and updates cached status', async () => {
    const draft = sampleDraft();
    rpcMock.call
      .mockResolvedValueOnce(new RpcResult(true, { draft }))
      .mockResolvedValueOnce(new RpcResult(true, { status: 'rejected' }));

    await client.get(DRAFT_ID);
    const result = await client.reject(DRAFT_ID, 1);

    expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-reject', {
      draftId: DRAFT_ID,
      draftRevision: 1,
    });
    expect(result.isSuccess()).toBe(true);
    expect(client.draftFor(DRAFT_ID)()?.status).toBe('rejected');
  });

  it('renews an expired draft via bots:draft-renew and replaces cached draft', async () => {
    const renewed = sampleDraft({ draftRevision: 2, status: 'pending-review' });
    rpcMock.call.mockResolvedValue(new RpcResult(true, { draft: renewed }));

    const result = await client.renew(DRAFT_ID);

    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-renew', {
      draftId: DRAFT_ID,
    });
    expect(result.isSuccess()).toBe(true);
    expect(client.draftFor(DRAFT_ID)()).toEqual(renewed);
  });

  it('reloads draft on valid bots:draft-changed push and ignores invalid payloads', async () => {
    const updated = sampleDraft({ draftRevision: 2 });
    rpcMock.call.mockResolvedValue(new RpcResult(true, { draft: updated }));

    client.handleMessage({
      type: BOT_DRAFT_CHANGED_MESSAGE,
      payload: { draftId: 'not-a-uuid' },
    });
    expect(rpcMock.call).not.toHaveBeenCalled();

    client.handleMessage({
      type: BOT_DRAFT_CHANGED_MESSAGE,
      payload: { draftId: DRAFT_ID },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-get', {
      draftId: DRAFT_ID,
    });
    expect(client.draftFor(DRAFT_ID)()?.draftRevision).toBe(2);
  });

  it('shares one follow-up reload between pushes that arrive during a reload', async () => {
    let resolveGet!: (value: unknown) => void;
    rpcMock.call
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveGet = resolve;
        }),
      )
      .mockResolvedValue(
        new RpcResult(true, { draft: sampleDraft({ draftRevision: 2 }) }),
      );
    const push = {
      type: BOT_DRAFT_CHANGED_MESSAGE,
      payload: { draftId: DRAFT_ID },
    };

    client.handleMessage({ type: 'other', payload: { draftId: DRAFT_ID } });
    client.handleMessage(push);
    client.handleMessage(push);
    client.handleMessage(push);

    expect(rpcMock.call).toHaveBeenCalledTimes(1);
    expect(rpcMock.call).toHaveBeenCalledWith('bots:draft-get', {
      draftId: DRAFT_ID,
    });
    resolveGet(new RpcResult(true, { draft: sampleDraft() }));
    await new Promise((resolve) => setTimeout(resolve));
    expect(rpcMock.call).toHaveBeenCalledTimes(2);
    expect(client.draftFor(DRAFT_ID)()?.draftRevision).toBe(2);

    // The queue is empty again: a later push reloads at once.
    client.handleMessage(push);
    expect(rpcMock.call).toHaveBeenCalledTimes(3);
  });

  it.each(['direct', 'push'])(
    'ignores late %s reads after rejection',
    async (source) => {
      const pending = new RpcResult(true, { draft: sampleDraft() });
      let finish!: (answer: typeof pending) => void;
      rpcMock.call
        .mockResolvedValueOnce(pending)
        .mockReturnValueOnce(
          new Promise<typeof pending>((resolve) => {
            finish = resolve;
          }),
        )
        .mockResolvedValueOnce(new RpcResult(true, { status: 'rejected' }));
      await client.get(DRAFT_ID);
      const read =
        source === 'direct'
          ? client.get(DRAFT_ID)
          : client.handleMessage({
              type: BOT_DRAFT_CHANGED_MESSAGE,
              payload: { draftId: DRAFT_ID },
            });
      await client.reject(DRAFT_ID, 1);
      finish(pending);
      await read;
      await new Promise((resolve) => setTimeout(resolve));
      expect(client.draftFor(DRAFT_ID)()?.status).toBe('rejected');
    },
  );
  it('ignores a lower revision but takes a new status of the same revision', async () => {
    const answer = async (overrides: Partial<BotDraftView>) => {
      rpcMock.call.mockResolvedValueOnce(
        new RpcResult(true, { draft: sampleDraft(overrides) }),
      );
      await client.get(DRAFT_ID);
      return client.draftFor(DRAFT_ID)();
    };

    await answer({ draftRevision: 2 });
    expect((await answer({ draftRevision: 1 }))?.draftRevision).toBe(2);
    expect(
      (await answer({ draftRevision: 2, status: 'expired' }))?.status,
    ).toBe('expired');
  });

  it('turns on the created bot via bots:draft-enable and updates the result', async () => {
    const created = sampleDraft({
      status: 'created',
      result: { botId: BOT_ID, revision: 1, enabled: false },
    });
    rpcMock.call
      .mockResolvedValueOnce(new RpcResult(true, { draft: created }))
      .mockResolvedValueOnce(
        new RpcResult(true, { botId: BOT_ID, revision: 2, enabled: true }),
      );

    await client.get(DRAFT_ID);
    await client.enable(DRAFT_ID);

    expect(rpcMock.call).toHaveBeenLastCalledWith('bots:draft-enable', {
      draftId: DRAFT_ID,
    });
    rpcMock.call.mockResolvedValueOnce(new RpcResult(true, { draft: created }));
    await client.get(DRAFT_ID);
    expect(client.draftFor(DRAFT_ID)()?.result).toEqual({
      botId: BOT_ID,
      revision: 2,
      enabled: true,
    });
  });

  it('exposes host accept availability from VSCodeService.isAvailableRemotely', () => {
    expect(client.canAcceptOnHost()).toBe(true);
    isRemoteClient = true;
    configSignal.set({
      workspaceRoot: '/work/acme-shop',
      isRemoteClient: true,
    });
    expect(client.canAcceptOnHost()).toBe(false);
    expect(isAvailableRemotelyMock).toHaveBeenCalledWith('bots:draft-accept');
  });
});
