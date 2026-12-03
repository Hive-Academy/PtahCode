import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import { MachinesApi } from './machines-api';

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
});
