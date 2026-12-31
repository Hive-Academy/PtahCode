import 'reflect-metadata';
jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: { RPC_HANDLER: Symbol.for('RpcHandler') },
  RpcUserError: class RpcUserError extends Error {
    constructor(
      message: string,
      readonly errorCode: string,
    ) {
      super(message);
    }
  },
}));
import {
  MACHINES_RPC_METHOD_NAMES,
  MACHINES_RPC_PARAMS_SCHEMAS,
  type MachineSecurityProfile,
  type ChatIPC,
  type MachinesRpcMethodName,
} from '@ptah-extension/shared';
import {
  V2_METHOD_SCHEMAS,
  WorkerClientError,
} from '@ptah-extension/worker-protocol';
import { MachinesRpcHandlers, mapMachineError } from './machines-rpc.handlers';
import { SshWorkerCommandError } from './ssh-worker-commands';
import { unavailableChat } from './chat-ipc';
import { MachineServiceError, type MachinesService } from './machines-service';
import { SshHostTrustError } from './ssh-host-trust';
import type { RpcHandler } from '@ptah-extension/vscode-core';

describe('MachinesRpcHandlers', () => {
  it('registers every method and rejects invalid params before dispatch', async () => {
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    const rpc = {
      registerMethod: (
        name: string,
        callback: (params: unknown) => Promise<unknown>,
      ) => registered.set(name, callback),
    } as unknown as RpcHandler;
    new MachinesRpcHandlers(rpc, {} as MachinesService).register();
    expect([...registered.keys()]).toEqual(MACHINES_RPC_METHOD_NAMES);
    const add = registered.get('machines:add');
    expect(add).toBeDefined();
    if (!add) throw new Error('machines:add not registered');
    await expect(add({ alias: '-evil' })).rejects.toMatchObject({
      errorCode: 'INVALID_PARAMS',
    });
  });
  it.each([
    ['VERSION_MISMATCH', 'MACHINE_VERSION_MISMATCH'],
    ['NOT_FOUND_OR_FORBIDDEN', 'MACHINE_NOT_FOUND_OR_FORBIDDEN'],
    ['PAIRING_REJECTED', 'MACHINE_PAIRING_REJECTED'],
    ['SESSION_DRIVEN_ELSEWHERE', 'SESSION_DRIVEN_ELSEWHERE'],
    ['DRIVER_LOCK_UNAVAILABLE', 'SESSION_DRIVER_LOCK_UNAVAILABLE'],
    ['TRANSCRIPT_UNAVAILABLE', 'MACHINE_TRANSCRIPT_UNAVAILABLE'],
    ['NOT_CONNECTED', 'MACHINE_UNREACHABLE'],
  ] as const)('maps %s to %s', (input, output) => {
    expect(mapMachineError(new WorkerClientError(input))).toMatchObject({
      errorCode: output,
    });
  });
  it('keeps the worker text of a transcript failure out of the parent error', () => {
    const mapped = mapMachineError(
      new WorkerClientError('TRANSCRIPT_UNAVAILABLE', {
        detail: { sessionId: 's-1' },
        cause: new Error('read failed at /home/x'),
      }),
    );
    expect(mapped.message).toBe(
      'The session transcript could not be read on the machine. Open the session again, or check the Ptah log on the machine.',
    );
    expect(mapped.message).not.toContain('/home/x');
  });
});

const profile = {
  preset: 'trusted-lan',
  overrides: {},
} satisfies MachineSecurityProfile;
const ref = { draftId: 'draft-1', revision: 0 };
const target = { machineId: 'm', revision: 0 };
const draft = { ...ref, alias: 'host', profile };
const selection = { mode: 'selected', workspaceIds: ['ws_0123456789ab'] };
const fingerprint = 'SHA256:' + 'A'.repeat(43);
const machine = {
  machineId: 'm',
  alias: 'host',
  displayName: 'host',
  state: 'unpaired',
  security: {
    revision: 0,
    profile,
    profileState: 'configured',
    pairing: 'unpaired',
    trust: 'verified',
    tunnel: 'normal',
    keyring: 'unknown',
    credentialStorage: 'none',
  },
};
const checks = {
  workerForward: true,
  shellDenied: true,
  commandDenied: true,
  subsystemDenied: true,
  reverseForwardDenied: true,
  otherDestinationDenied: true,
};

function register(service: object) {
  const registered = new Map<string, (params: unknown) => Promise<unknown>>();
  const rpc = {
    registerMethod: (
      name: string,
      handler: (params: unknown) => Promise<unknown>,
    ) => {
      registered.set(name, handler);
    },
  } as unknown as RpcHandler;
  new MachinesRpcHandlers(rpc, service as MachinesService).register();
  return {
    names: [...registered.keys()],
    invoke: (name: MachinesRpcMethodName, params: unknown) => {
      const handler = registered.get(name);
      if (!handler) throw new Error(`Missing ${name}`);
      return handler(params);
    },
  };
}

const connection = { machineId: 'm', workerId: 'w', connectionGeneration: 1 };
const scope = { workspaceId: 'ws' };
const session = { ...scope, sessionId: 's' };
const work = { ...scope, workId: 'k', generation: 0 };
const command = { operationId: 'op' };
const turn = {
  ...command,
  ...scope,
  prompt: 'hello',
  wait: { questionMs: null, hookMs: 3_570_000 },
  settings: { mode: 'ask', model: 'model', effort: null, catalogRevision: 0 },
};
const view = { ownerId: 'o', leaseId: 'l' };
function chat(call: object, extra: object = {}) {
  return { ...connection, call, ...extra };
}
const chatCalls = {
  'session.start': turn,
  'session.continue': { ...turn, ...session },
  'session.attach': {
    ...session,
    cursor: 'c',
    cursorPosition: { epoch: 'e', afterSeq: 0 },
  },
  'session.detach': session,
  'models.list': scope,
  'session.mode.set': { ...command, target: work, revision: 0, mode: 'plan' },
  'operation.get': { ...command, workspaceId: null },
  'work.list': {},
  'work.watch': { epoch: 'e', revision: 0 },
  'work.get': work,
  'work.policy.set': { ...command, ...work, questionMs: 1 },
  'work.stop': { ...command, ...work },
  'permission.respond': {
    ...command,
    ...work,
    requestId: 'r',
    value: { decision: 'deny', reason: 'no' },
  },
  'question.respond': {
    ...command,
    ...work,
    requestId: 'r',
    answers: { question: 'answer' },
  },
  'capacity.get': {},
  'capacity.set': { ...command, limit: 1 },
} satisfies Record<ChatIPC['call']['method'], object>;
const chatInputs = Object.entries(chatCalls).map(
  ([method, params]) =>
    [
      method,
      params,
      method === 'session.attach' || method === 'session.detach'
        ? { view }
        : {},
    ] as const,
);

describe('machines:chat without a bound chat connection', () => {
  const { invoke } = register({ chat: unavailableChat });
  const refused = { errorCode: 'INVALID_PARAMS' };

  it.each(chatInputs)(
    'answers %s with unavailable',
    async (method, params, extra) => {
      const input = chat({ method, params }, extra);
      expect(MACHINES_RPC_PARAMS_SCHEMAS['machines:chat'].parse(input)).toEqual(
        input,
      );
      await expect(invoke('machines:chat', input)).resolves.toEqual({
        method,
        response: {
          ok: false,
          error: { code: 'UNSUPPORTED', reason: 'Remote chat is unavailable.' },
        },
      });
    },
  );

  it('has one call for each worker method that a renderer may use', () => {
    const { 'controller.bind': _bind, ...methods } = V2_METHOD_SCHEMAS;
    expect(Object.keys(chatCalls).sort()).toEqual(Object.keys(methods).sort());
    for (const [method, params] of Object.entries(chatCalls)) {
      const { params: schema } = methods[method as keyof typeof chatCalls];
      const input =
        'operationId' in params
          ? { ...params, controllerId: 'controller' }
          : params;
      expect(schema.parse(input)).toEqual(input);
    }
  });

  it.each(chatInputs)(
    'rejects a controller, profile or secret supplied to %s',
    async (method, params, extra) => {
      for (const key of ['controllerId', 'profile', 'token', 'adminKey']) {
        const added = { [key]: 'private-material' };
        for (const input of [
          chat({ method, params: { ...params, ...added } }, extra),
          chat({ method, params, ...added }, extra),
          chat({ method, params }, { ...extra, ...added }),
        ])
          await expect(invoke('machines:chat', input)).rejects.toMatchObject({
            ...refused,
            message: 'Invalid machine parameters',
          });
      }
    },
  );

  it.each([
    ['controller.bind', { method: 'controller.bind', params: {} }],
    [
      'controller.bind with an ID',
      { method: 'controller.bind', params: { controllerId: 'c' } },
    ],
    ['an admin method', { method: 'admin.work.list', params: {} }],
    ['an inherited method', { method: 'auth', params: { token: 't' } }],
    ['an unknown method', { method: 'work.unknown', params: {} }],
    ['missing params', { method: 'capacity.get' }],
    ['a missing work ref', { method: 'work.stop', params: command }],
    [
      'a nested controllerId',
      {
        method: 'session.mode.set',
        params: {
          ...chatCalls['session.mode.set'],
          target: { ...work, controllerId: 'c' },
        },
      },
    ],
    [
      'an unknown mode',
      {
        method: 'session.start',
        params: { ...turn, settings: { ...turn.settings, mode: 'root' } },
      },
    ],
    [
      'an overlong hook wait',
      {
        method: 'session.start',
        params: { ...turn, wait: { questionMs: null, hookMs: 3_570_001 } },
      },
    ],
    ['an attach without a view', { method: 'session.attach', params: session }],
  ])('rejects %s', async (_name, call) => {
    await expect(invoke('machines:chat', chat(call))).rejects.toMatchObject(
      refused,
    );
  });

  it('rejects a view on other calls and a malformed connection', async () => {
    const call = { method: 'capacity.get', params: {} };
    for (const input of [
      null,
      {},
      chat(call, { view }),
      chat(call, { workerId: '' }),
      chat(call, { connectionGeneration: -1 }),
    ])
      await expect(invoke('machines:chat', input)).rejects.toMatchObject(
        refused,
      );
  });
});

describe('validated machine dispatch', () => {
  it('passes the proposed observation profile and maps paste mismatch to a public outcome', async () => {
    const proposedProfile = {
      preset: 'strict',
      overrides: {},
    } satisfies MachineSecurityProfile;
    const observed = {
      status: 'observed',
      observationId: 'check',
      fingerprint,
      host: 'host',
      port: 22,
    };
    const hostKeyObserve = jest.fn(async () => observed);
    const saveProfile = jest.fn(async () => ({ machine }));
    const { invoke } = register({ hostKeyObserve, saveProfile });

    const observe = { ...target, proposedProfile };
    await expect(invoke('machines:hostKey.observe', observe)).resolves.toEqual(
      observed,
    );
    expect(hostKeyObserve).toHaveBeenCalledWith(observe);

    const apply = {
      ...target,
      profile: proposedProfile,
      observationId: observed.observationId,
      expectedFingerprint: fingerprint,
    };
    await expect(invoke('machines:profile.apply', apply)).resolves.toEqual({
      status: 'applied',
      machine,
    });
    expect(saveProfile).toHaveBeenCalledWith(
      target.machineId,
      target.revision,
      proposedProfile,
      observed.observationId,
      fingerprint,
    );
    saveProfile.mockRejectedValueOnce(
      new SshHostTrustError('fingerprint-mismatch'),
    );
    await expect(invoke('machines:profile.apply', apply)).resolves.toEqual({
      status: 'fingerprint-mismatch',
    });
    await expect(
      invoke('machines:profile.apply', { ...apply, profile }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(saveProfile).toHaveBeenCalledTimes(2);
  });

  it('dispatches every registered method and returns its public result', async () => {
    const secret = 'private-material';
    const removed = { status: 'removed' };
    const attached = { mode: 'log', epoch: 'e', fromSeq: 0, headSeq: 0 };
    const preflight = {
      keyring: 'available',
      credentialStorage: 'none',
      decision: 'allowed',
    };
    const observed = {
      status: 'observed',
      observationId: 'check',
      fingerprint,
      host: 'host',
      port: 22,
    };
    const callResults = {
      'workspaces.list': [],
      'sessions.list': [],
      'session.start': { sessionId: 's', turnId: 't' },
      'session.continue': { turnId: 't' },
      'session.stop': { stopped: true },
      'permission.respond': { applied: true },
    };
    const service = {
      list: jest.fn(async () => ({ machines: [machine] })),
      sshAliases: jest.fn(async () => ({ aliases: ['host'] })),
      add: jest.fn(async () => ({ machine })),
      pair: jest.fn(async () => ({ machine })),
      pairViaSsh: jest.fn(async () => ({ machine })),
      retry: jest.fn(async () => ({ machine })),
      remove: jest.fn(async () => ({
        removed: true,
        credentialExisted: true,
        revokeAttempted: true,
        revokedOnWorker: true,
        cleanup: { status: 'not-needed' },
      })),
      readiness: jest.fn(async () => ({
        machineId: 'm',
        remote: null,
        local: { ready: true, checks: [] },
      })),
      call: jest.fn(
        async (_id: string, method: keyof typeof callResults) =>
          callResults[method],
      ),
      chat: jest.fn(unavailableChat),
      attach: jest.fn(async () => attached),
      detach: jest.fn(async () => ({ detached: true })),
      draftCreate: jest.fn(async () => draft),
      draftUpdate: jest.fn(async () => ({ ...draft, revision: 1 })),
      draftCancel: jest.fn(async () => ({ ...removed, stderr: secret })),
      draftSave: jest.fn(async () => ({ status: 'saved', draft })),
      hostKeyObserve: jest.fn(async () => observed),
      hostKeyConfirm: jest.fn(async () => ({
        status: 'verified',
        fingerprint,
      })),
      tunnelInstall: jest.fn(async () => ({
        status: 'verified',
        intent: { operationId: 'op', publicKey: 'public' },
        identityFile: secret,
        checks,
      })),
      tunnelCleanup: jest.fn(async () => ({ ...removed, stderr: secret })),
      inventory: jest.fn(async () => ({ ...ref, status: 'unavailable' })),
      storagePreflight: jest.fn(async () => preflight),
      saveProfile: jest.fn(async () => ({ machine })),
    };
    const { names, invoke } = register(service);
    const pairs = {
      'machines:list': [{}, { machines: [machine] }],
      'machines:sshAliases': [{}, { aliases: ['host'] }],
      'machines:add': [{ alias: 'host' }, { machine }],
      'machines:pair': [
        { ...target, code: 'test-code', selection },
        { status: 'paired', machine },
      ],
      'machines:pairViaSsh': [
        { ...target, selection },
        { status: 'paired', machine },
      ],
      'machines:remove': [
        { ...target, mode: 'standard' },
        {
          status: 'removed',
          hadCredential: true,
          revokedOnWorker: true,
          revokeAttempted: true,
          remoteRevocation: 'revoked',
          tunnelCleanup: { status: 'not-needed' },
        },
      ],
      'machines:retry': [{ machineId: 'm' }, { machine }],
      'machines:readiness': [
        { machineId: 'm' },
        { machineId: 'm', remote: null, local: { ready: true, checks: [] } },
      ],
      'machines:workspaces': [{ machineId: 'm' }, { workspaces: [] }],
      'machines:sessions': [
        { machineId: 'm', workspaceId: 'w' },
        { sessions: [] },
      ],
      'machines:session.attach': [{ machineId: 'm', sessionId: 's' }, attached],
      'machines:session.detach': [
        { machineId: 'm', sessionId: 's' },
        { detached: true },
      ],
      'machines:session.replay': [
        { machineId: 'm', sessionId: 's', afterSeq: 7 },
        attached,
      ],
      'machines:session.start': [
        { machineId: 'm', workspaceId: 'w', prompt: 'hello' },
        callResults['session.start'],
      ],
      'machines:session.continue': [
        { machineId: 'm', sessionId: 's', prompt: 'hello' },
        callResults['session.continue'],
      ],
      'machines:session.stop': [
        { machineId: 'm', sessionId: 's' },
        callResults['session.stop'],
      ],
      'machines:permission.respond': [
        {
          machineId: 'm',
          sessionId: 's',
          requestId: 'r',
          decision: 'deny',
        },
        callResults['permission.respond'],
      ],
      'machines:chat': [
        chat({ method: 'capacity.get', params: {} }),
        {
          method: 'capacity.get',
          response: {
            ok: false,
            error: {
              code: 'UNSUPPORTED',
              reason: 'Remote chat is unavailable.',
            },
          },
        },
      ],
      'machines:draft.create': [{ alias: 'host', profile }, draft],
      'machines:draft.update': [
        { ...ref, alias: 'host', profile },
        { ...draft, revision: 1 },
      ],
      'machines:draft.cancel': [ref, removed],
      'machines:draft.save': [ref, { status: 'saved', draft }],
      'machines:hostKey.observe': [ref, observed],
      'machines:hostKey.confirm': [
        {
          target: ref,
          observationId: 'check',
          expectedFingerprint: fingerprint,
        },
        { status: 'verified', fingerprint },
      ],
      'machines:tunnel.install': [
        { ...ref, operationId: 'op' },
        { status: 'verified', operationId: 'op', checks },
      ],
      'machines:tunnel.cleanup': [{ target: ref, operationId: 'op' }, removed],
      'machines:inventory': [ref, { ...ref, status: 'unavailable' }],
      'machines:storage.preflight': [ref, preflight],
      'machines:profile.apply': [
        { ...target, profile },
        { status: 'applied', machine },
      ],
    } satisfies Record<MachinesRpcMethodName, [object, unknown]>;
    expect(names).toEqual(Object.keys(pairs));
    for (const name of MACHINES_RPC_METHOD_NAMES) {
      const [params, expected] = pairs[name];
      expect(MACHINES_RPC_PARAMS_SCHEMAS[name].parse(params)).toEqual(params);
      await expect(
        invoke(name, { ...params, stderr: secret }),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: 'Invalid machine parameters',
      });
      const result = await invoke(name, params);
      expect(result).toEqual(expected);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    expect(service.add).toHaveBeenCalledTimes(1);
    expect(service.pair).toHaveBeenCalledWith('m', 'test-code', {
      revision: 0,
      selection,
    });
    expect(service.pairViaSsh).toHaveBeenCalledWith('m', {
      revision: 0,
      selection,
    });
    expect(service.tunnelInstall).toHaveBeenCalledWith(ref, 'op');
    expect(service.tunnelCleanup).toHaveBeenCalledWith(ref, 'op');
    expect(service.attach.mock.calls).toEqual([
      ['m', 's'],
      ['m', 's', 7],
    ]);
    expect(service.call.mock.calls).toEqual([
      ['m', 'workspaces.list', {}],
      ['m', 'sessions.list', { workspaceId: 'w' }],
      ['m', 'session.start', { workspaceId: 'w', prompt: 'hello' }],
      ['m', 'session.continue', { sessionId: 's', prompt: 'hello' }],
      ['m', 'session.stop', { sessionId: 's' }],
      [
        'm',
        'permission.respond',
        { sessionId: 's', requestId: 'r', decision: 'deny' },
      ],
    ]);
  });

  it('rejects absent or malformed selection before either pairing operation', async () => {
    const service = { pair: jest.fn(), pairViaSsh: jest.fn() };
    const { invoke } = register(service);
    for (const invalid of [
      undefined,
      { mode: 'selected', workspaceIds: [] },
      { mode: 'all' },
    ]) {
      await expect(
        invoke('machines:pair', {
          ...target,
          code: 'sensitive-code',
          selection: invalid,
        }),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: 'Invalid machine parameters',
      });
      await expect(
        invoke('machines:pairViaSsh', { ...target, selection: invalid }),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: 'Invalid machine parameters',
      });
    }
    expect(service.pair).not.toHaveBeenCalled();
    expect(service.pairViaSsh).not.toHaveBeenCalled();
  });

  it('projects the cleanup gate and exposes only the public ID of an unrevoked grant', async () => {
    const pair = jest
      .fn()
      .mockRejectedValueOnce(
        new MachineServiceError(
          'MACHINE_UNREACHABLE',
          'sensitive diagnostic',
          undefined,
          { reason: 'cleanup-pending' },
        ),
      )
      .mockRejectedValueOnce(
        new MachineServiceError(
          'MACHINE_PAIRING_REJECTED',
          'sensitive diagnostic',
          {
            status: 'rejected-grant',
            reason: 'worker-mismatch',
            expectedWorkspaceIds: selection.workspaceIds,
            grantedWorkspaceIds: [],
            compensation: {
              remoteRevocation: {
                status: 'cleanup-failed',
                tokenId: 'public-id',
              },
              localCleanup: 'removed',
            },
          },
        ),
      );
    const { invoke } = register({ pairViaSsh: pair });
    await expect(
      invoke('machines:pairViaSsh', { ...target, selection }),
    ).resolves.toEqual({ status: 'cleanup-pending' });
    await expect(
      invoke('machines:pairViaSsh', { ...target, selection }),
    ).resolves.toEqual({
      status: 'rejected-grant',
      reason: 'worker-mismatch',
      expectedWorkspaceIds: selection.workspaceIds,
      grantedWorkspaceIds: [],
      compensation: {
        remoteRevocation: { status: 'failed', tokenId: 'public-id' },
        localCleanup: 'removed',
      },
    });
  });

  it('preserves compensation when a pairing generation goes stale after issuance', async () => {
    const pairViaSsh = jest.fn().mockRejectedValue(
      new MachineServiceError('MACHINE_PAIRING_REJECTED', 'internal message', {
        status: 'stale',
        compensation: {
          remoteRevocation: { status: 'cleanup-failed', tokenId: 'public-id' },
          localCleanup: 'failed',
        },
      }),
    );
    const { invoke } = register({ pairViaSsh });
    await expect(
      invoke('machines:pairViaSsh', { ...target, selection }),
    ).resolves.toEqual({
      status: 'stale',
      compensation: {
        remoteRevocation: { status: 'failed', tokenId: 'public-id' },
        localCleanup: 'failed',
      },
    });
  });

  it('keeps trust-gated removal separate from explicit local removal', async () => {
    const remove = jest
      .fn()
      .mockRejectedValueOnce(new SshHostTrustError('host-key-changed'))
      .mockResolvedValueOnce({
        removed: true,
        credentialExisted: true,
        revokeAttempted: false,
        revokedOnWorker: false,
        cleanup: { status: 'pending', operationId: 'op' },
      });
    const { invoke } = register({ remove });
    await expect(
      invoke('machines:remove', { ...target, mode: 'standard' }),
    ).resolves.toEqual({ status: 'trust-required' });
    await expect(
      invoke('machines:remove', { ...target, mode: 'local-only' }),
    ).resolves.toEqual({
      status: 'removed',
      hadCredential: true,
      revokeAttempted: false,
      revokedOnWorker: false,
      remoteRevocation: 'not-attempted',
      tunnelCleanup: { status: 'pending', operationId: 'op' },
    });
    expect(remove.mock.calls).toEqual([
      ['m', 'standard', 0],
      ['m', 'local-only', 0],
    ]);
  });
});

it('uses fixed text for worker errors and maps SSH failures', () => {
  const secret = 'hostile worker message';
  const mapped = mapMachineError(
    new WorkerClientError('PAIRING_REJECTED', { detail: secret }),
  );
  expect(mapped.message).not.toContain(secret);
  expect(mapped).toMatchObject({ errorCode: 'MACHINE_PAIRING_REJECTED' });
  const ssh = mapMachineError(
    new SshWorkerCommandError('invalid-output', secret),
  );
  expect(ssh).toMatchObject({ errorCode: 'MACHINE_VERSION_MISMATCH' });
  expect(ssh.message).not.toContain(secret);
  const trust = mapMachineError(
    new SshWorkerCommandError('trust-required', secret),
  );
  expect(trust).toMatchObject({ errorCode: 'MACHINE_TRUST_REQUIRED' });
  expect(trust.message).not.toContain(secret);
});

it('logs an unknown machine error while returning fixed user text', () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const mapped = mapMachineError(new Error('Invalid workspace option'));
    expect(log).toHaveBeenCalledWith('Unexpected machines RPC error.');
    expect(mapped).toMatchObject({ errorCode: 'MACHINE_UNREACHABLE' });
    expect(mapped.message).not.toContain('Invalid workspace option');
    mapMachineError(new Error('token=private-value'));
    mapMachineError(new Error('SSH stderr with raw code or private-key bytes'));
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /private-value|raw code|private-key|Invalid workspace option/,
    );
  } finally {
    log.mockRestore();
  }
});
