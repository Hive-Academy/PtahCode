import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import type { Binding, Intent, Op, Owner } from '@ptah-extension/chat-types';
import { MachinesApi, type RemoteChatContext } from './machines-api';

const profile = { preset: 'trusted-lan', overrides: {} } as const;
const strictProfile = { preset: 'strict', overrides: {} } as const;
const draft = { draftId: 'draft-1', revision: 2 };
const machine = { machineId: 'm', revision: 5 };
const selection = {
  mode: 'selected' as const,
  workspaceIds: ['ws_0123456789ab'],
};

describe('MachinesApi', () => {
  let api: MachinesApi;
  let call: jest.Mock;

  beforeEach(() => {
    call = jest.fn().mockResolvedValue({ success: true, data: {} });
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: { call } }],
    });
    api = TestBed.inject(MachinesApi);
  });

  it('passes paste proof and returns the host fingerprint mismatch', async () => {
    const response = new RpcResult(true, { status: 'fingerprint-mismatch' });
    const params = {
      ...machine,
      profile: strictProfile,
      observationId: 'obs',
      expectedFingerprint: 'SHA256:' + 'A'.repeat(43),
    };
    call.mockResolvedValueOnce(response);
    expect(await api.profileApply(params)).toBe(response);
    expect(call).toHaveBeenCalledWith('machines:profile.apply', params);
  });

  it('refuses paste proof outside the paste policy before calling the host', async () => {
    const result = await api.profileApply({
      ...machine,
      profile,
      observationId: 'obs',
      expectedFingerprint: 'SHA256:' + 'A'.repeat(43),
    });
    expect(result.isSuccess()).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    ['list', () => api.list(), 'machines:list', {}],
    ['sshAliases', () => api.sshAliases(), 'machines:sshAliases', {}],
    ['add', () => api.add('horus'), 'machines:add', { alias: 'horus' }],
    [
      'pair',
      () => api.pair({ ...machine, draft, selection, code: 'ABCD1234' }),
      'machines:pair',
      { ...machine, draft, selection, code: 'ABCD1234' },
    ],
    [
      'pairViaSsh',
      () =>
        api.pairViaSsh({
          ...machine,
          draft,
          selection,
          acknowledgePlaintext: true,
        }),
      'machines:pairViaSsh',
      { ...machine, draft, selection, acknowledgePlaintext: true },
    ],
    [
      'remove',
      () => api.remove({ ...machine, mode: 'local-only' }),
      'machines:remove',
      { ...machine, mode: 'local-only' },
    ],
    [
      'draftCreate',
      () => api.draftCreate({ alias: 'horus', profile, machineId: 'm' }),
      'machines:draft.create',
      { alias: 'horus', profile, machineId: 'm' },
    ],
    [
      'draftUpdate',
      () => api.draftUpdate({ ...draft, alias: 'horus', profile }),
      'machines:draft.update',
      { ...draft, alias: 'horus', profile },
    ],
    [
      'draftCancel',
      () => api.draftCancel(draft),
      'machines:draft.cancel',
      draft,
    ],
    ['draftSave', () => api.draftSave(draft), 'machines:draft.save', draft],
    [
      'hostKeyObserve',
      () => api.hostKeyObserve(draft),
      'machines:hostKey.observe',
      draft,
    ],
    [
      'hostKeyConfirm',
      () => api.hostKeyConfirm({ target: machine, observationId: 'obs' }),
      'machines:hostKey.confirm',
      { target: machine, observationId: 'obs' },
    ],
    [
      'hostKeyObserve for a proposed profile',
      () => api.hostKeyObserve({ ...machine, proposedProfile: strictProfile }),
      'machines:hostKey.observe',
      { ...machine, proposedProfile: strictProfile },
    ],
    [
      'tunnelInstall',
      () => api.tunnelInstall({ ...draft, operationId: 'op' }),
      'machines:tunnel.install',
      { ...draft, operationId: 'op' },
    ],
    [
      'tunnelCleanup',
      () => api.tunnelCleanup({ target: machine, operationId: 'op' }),
      'machines:tunnel.cleanup',
      { target: machine, operationId: 'op' },
    ],
    ['inventory', () => api.inventory(draft), 'machines:inventory', draft],
    [
      'storagePreflight',
      () => api.storagePreflight(machine),
      'machines:storage.preflight',
      machine,
    ],
    [
      'profileApply',
      () => api.profileApply({ ...machine, profile, observationId: 'obs' }),
      'machines:profile.apply',
      { ...machine, profile, observationId: 'obs' },
    ],
    ['retry', () => api.retry('m'), 'machines:retry', { machineId: 'm' }],
    [
      'readiness',
      () => api.readiness('m'),
      'machines:readiness',
      { machineId: 'm' },
    ],
    [
      'workspaces',
      () => api.workspaces('m'),
      'machines:workspaces',
      { machineId: 'm' },
    ],
    [
      'sessions',
      () => api.sessions('m', 'w'),
      'machines:sessions',
      { machineId: 'm', workspaceId: 'w' },
    ],
    [
      'attach',
      () => api.attach('m', 's'),
      'machines:session.attach',
      { machineId: 'm', sessionId: 's' },
    ],
    [
      'detach',
      () => api.detach('m', 's'),
      'machines:session.detach',
      { machineId: 'm', sessionId: 's' },
    ],
    [
      'replay',
      () => api.replay('m', 's', 7),
      'machines:session.replay',
      { machineId: 'm', sessionId: 's', afterSeq: 7 },
    ],
    [
      'start',
      () => api.start({ machineId: 'm', workspaceId: 'w', prompt: 'hi' }),
      'machines:session.start',
      { machineId: 'm', workspaceId: 'w', prompt: 'hi' },
    ],
    [
      'continue',
      () => api.continue('m', 's', 'more'),
      'machines:session.continue',
      { machineId: 'm', sessionId: 's', prompt: 'more' },
    ],
    [
      'stop',
      () => api.stop('m', 's'),
      'machines:session.stop',
      { machineId: 'm', sessionId: 's' },
    ],
    [
      'respondPermission',
      () =>
        api.respondPermission({
          machineId: 'm',
          sessionId: 's',
          requestId: 'r',
          decision: 'deny',
        }),
      'machines:permission.respond',
      { machineId: 'm', sessionId: 's', requestId: 'r', decision: 'deny' },
    ],
  ] as const)(
    'routes %s through the request service',
    async (_name, invoke, method, params) => {
      await invoke();
      expect(call).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenCalledWith(method, params);
    },
  );

  it('rejects credential properties even on structurally assignable inputs', async () => {
    const injectedSelection = { ...selection, token: 'unexpected' };
    const injectedDraft = { ...draft, privateKey: 'unexpected' };

    expect(
      (
        await api.pairViaSsh({ ...machine, selection: injectedSelection })
      ).isSuccess(),
    ).toBe(false);
    expect((await api.storagePreflight(injectedDraft)).isSuccess()).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });

  it('preserves the typed RPC error from the request service', async () => {
    const error = new RpcResult(
      false,
      undefined,
      'SSH unavailable',
      'MACHINE_UNREACHABLE',
    );
    call.mockResolvedValueOnce(error);
    expect(await api.hostKeyObserve(machine)).toBe(error);
  });

  describe('chat transport', () => {
    const work = { workspaceId: 'ws', workId: 'k', generation: 1 };
    const turn = {
      settings: { mode: 'ask', model: 'x', effort: null, catalogRevision: 1 },
      wait: { questionMs: null, hookMs: 60_000 },
    } as const;
    const context: RemoteChatContext = {
      connectionGeneration: 3,
      leaseId: 'lease',
      operationId: 'op',
      turn,
      liveRevision: 4,
    };
    const bound: Binding = { phase: 'bound', sessionId: 's' };
    const ownerWith = (binding: Binding): Owner => ({
      ownerId: 'o',
      revision: 1,
      target: {
        kind: 'remote',
        location: {
          machineId: 'm',
          workerId: 'w',
          label: 'Box',
          workspaceId: 'ws',
          workspaceLabel: 'Project',
        },
        binding,
      },
    });
    const run = (
      op: Op,
      input: unknown,
      binding: Binding = bound,
      extra: Partial<RemoteChatContext> = {},
    ) => {
      const owner = ownerWith(binding);
      const publish = jest.fn();
      const transport = api.createChatTransport({
        context: () => ({ ...context, ...extra }),
        publish,
      });
      return {
        publish,
        done: transport(owner, { owner, op, input } as Intent),
      };
    };
    const answer = (method: string, response: object) =>
      call.mockResolvedValue(new RpcResult(true, { method, response }));

    it('stays blocked without ports or a current context', async () => {
      const owner = ownerWith(bound);
      const intent: Intent = { owner, op: 'list', input: null };
      for (const ports of [
        undefined,
        { context: () => null, publish: jest.fn() },
      ])
        await expect(
          api.createChatTransport(ports)(owner, intent),
        ).resolves.toMatchObject({ state: 'blocked' });
      expect(call).not.toHaveBeenCalled();
    });

    const draft: Binding = { phase: 'draft' };
    const send = { text: 'hello', draftRevision: 1 };
    const first = { operationId: 'op', workspaceId: 'ws', prompt: 'hello' };
    const answers = { why: 'yes' };
    const allow = { decision: 'allow' };
    it.each([
      ['send', send, draft, 'session.start', { ...first, ...turn }],
      [
        'send',
        send,
        bound,
        'session.continue',
        { ...first, ...turn, sessionId: 's' },
      ],
      [
        'selectMode',
        { mode: 'plan' },
        bound,
        'session.mode.set',
        {
          operationId: 'op',
          target: { workspaceId: 'ws', sessionId: 's' },
          revision: 4,
          mode: 'plan',
        },
      ],
      [
        'stop',
        { work },
        { phase: 'unbound', work },
        'work.stop',
        { operationId: 'op', ...work },
      ],
      [
        'permission',
        { requestId: 'r', work, value: allow },
        bound,
        'permission.respond',
        { operationId: 'op', ...work, requestId: 'r', value: allow },
      ],
      [
        'question',
        { requestId: 'r', work, answers },
        bound,
        'question.respond',
        { operationId: 'op', ...work, requestId: 'r', answers },
      ],
      ['open', null, { phase: 'unbound', work }, 'work.get', work],
      ['list', null, bound, 'work.list', {}],
      ['catalog', null, bound, 'models.list', { workspaceId: 'ws' }],
    ] as const)(
      'maps %s to one strict call',
      async (op, input, binding, method, params) => {
        answer(method, { ok: true, result: {} });
        const { publish, done } = run(op, input, binding as Binding);
        await expect(done).resolves.toEqual({ state: 'done' });
        expect(call.mock.calls).toEqual([
          [
            'machines:chat',
            {
              machineId: 'm',
              workerId: 'w',
              connectionGeneration: 3,
              call: { method, params },
            },
          ],
        ]);
        expect(publish).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['open', null, {}],
      [
        'replay',
        { epoch: 'e', afterSeq: 2 },
        { cursorPosition: { epoch: 'e', afterSeq: 2 } },
      ],
    ] as const)('attaches for %s with its lease', async (op, input, extra) => {
      answer('session.attach', { ok: true, result: {} });
      await expect(run(op, input).done).resolves.toEqual({ state: 'done' });
      expect(call.mock.calls[0][1]).toMatchObject({
        view: { ownerId: 'o', leaseId: 'lease' },
        call: {
          method: 'session.attach',
          params: { workspaceId: 'ws', sessionId: 's', ...extra },
        },
      });
    });

    it('reports a definite refusal, and never a lost or repeated command', async () => {
      const error = { code: 'FULL', reason: 'The machine is full.' };
      const work = null;
      for (const [response, state] of [
        [{ ok: false, error }, 'blocked'],
        [
          { ok: true, result: { operationId: 'op', state: 'refused', error } },
          'blocked',
        ],
        [
          { ok: true, result: { operationId: 'op', state: 'unknown', work } },
          'unknown',
        ],
        [
          { ok: false, error: { code: 'ID_CONFLICT', reason: 'Again.' } },
          'unknown',
        ],
      ] as const) {
        answer('session.continue', response);
        await expect(run('send', send).done).resolves.toMatchObject({ state });
      }
      call.mockResolvedValue(new RpcResult(false, undefined, 'timeout'));
      await expect(run('send', send).done).resolves.toMatchObject({
        state: 'unknown',
      });
      await expect(run('list', null).done).resolves.toMatchObject({
        state: 'blocked',
      });
    });

    it('accepts only a model and effort of the machine', async () => {
      answer('models.list', {
        ok: true,
        result: { models: [{ id: 'x', efforts: ['low'] }] },
      });
      for (const [input, state] of [
        [{ model: 'x', effort: 'low' }, 'done'],
        [{ model: 'x', effort: 'max' }, 'blocked'],
        [{ model: 'x', effort: null }, 'blocked'],
        [{ model: 'y', effort: 'low' }, 'blocked'],
      ] as const)
        await expect(run('selectModel', input).done).resolves.toMatchObject({
          state,
        });
    });

    it('makes no call that it cannot complete', async () => {
      const starting: Binding = { phase: 'starting', operationId: 'op' };
      for (const { done } of [
        run('send', send, starting),
        run('send', send, bound, { turn: null }),
        run('send', { ...send, text: '' }),
        run('selectMode', { mode: 'ask' }, bound, { liveRevision: null }),
        run('stop', { work: null }),
        run('open', null, draft),
      ])
        await expect(done).resolves.toMatchObject({ state: 'blocked' });
      await expect(
        run('selectMode', { mode: 'ask' }, draft).done,
      ).resolves.toEqual({ state: 'done' });
      expect(call).not.toHaveBeenCalled();
      call.mockResolvedValue(new RpcResult(true, {}));
      await expect(run('retryConnection', null).done).resolves.toEqual({
        state: 'done',
      });
      expect(call).toHaveBeenCalledWith('machines:retry', { machineId: 'm' });
    });
  });
});
