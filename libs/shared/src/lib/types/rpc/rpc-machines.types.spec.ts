import { RPC_METHOD_NAMES } from '../rpc.types';
import { MESSAGE_TYPES } from '../messages/message-constants';
import type { MessagePayloadMap } from '../messages/payload-map';
import type { RpcUserErrorCode } from './rpc-error-codes.types';
import {
  MACHINE_CONNECTION_STATES,
  MACHINE_STATE_REASONS,
  MACHINE_PROMPT_MAX_LENGTH,
  MACHINE_SSH_ALIAS_PATTERN,
  MACHINES_RPC_METHOD_NAMES,
  MACHINES_RPC_PARAMS_SCHEMAS,
  MachinesAddParamsSchema,
  MachineDraftSchema,
  MachinePairingSelectionSchema,
  MachinesDraftUpdateParamsSchema,
  MachinesHostKeyConfirmParamsSchema,
  MachinesHostKeyObserveParamsSchema,
  MachinesInventoryResultSchema,
  MachinesProfileAddParamsSchema,
  MachinesProfileApplyParamsSchema,
  MachinesProfileApplyResultSchema,
  MachinesProfilePairParamsSchema,
  MachinesProfilePairResultSchema,
  MachinesProfilePairViaSshParamsSchema,
  MachinesProfileRemoveResultSchema,
  MachinesSecurityStatePayloadSchema,
  MachinesStatePayloadSchema,
  MachinesStoragePreflightResultSchema,
  MachinesTunnelInstallResultSchema,
  MachinesListParamsSchema,
  MachinesPairParamsSchema,
  MachinesPermissionRespondParamsSchema,
  MachinesSessionContinueParamsSchema,
  MachinesSessionReplayParamsSchema,
  MachinesSessionStartParamsSchema,
  type MachinesEventPayload,
  type MachinesRpcRegistryInSync,
  type MachineStateReason,
  type MachinesStatePayload,
} from './rpc-machines.types';

describe('machines:* renderer contract', () => {
  it('lists each method once, under the machines: prefix', () => {
    expect(
      RPC_METHOD_NAMES.filter((method) => method.startsWith('machines:')),
    ).toEqual(MACHINES_RPC_METHOD_NAMES);
    const inSync: MachinesRpcRegistryInSync = true;
    expect(inSync).toBe(true);
    expect(new Set(MACHINES_RPC_METHOD_NAMES).size).toBe(
      MACHINES_RPC_METHOD_NAMES.length,
    );
    for (const name of MACHINES_RPC_METHOD_NAMES) {
      expect(name.startsWith('machines:')).toBe(true);
    }
  });

  it('has a params schema for exactly the listed methods', () => {
    expect(Object.keys(MACHINES_RPC_PARAMS_SCHEMAS).sort()).toEqual(
      [...MACHINES_RPC_METHOD_NAMES].sort(),
    );
  });

  it('rejects unknown keys on every params schema', () => {
    for (const schema of Object.values(MACHINES_RPC_PARAMS_SCHEMAS)) {
      expect(schema.safeParse({ smuggled: true }).success).toBe(false);
    }
    expect(MachinesListParamsSchema.safeParse({}).success).toBe(true);
  });

  describe('machines:add alias', () => {
    it.each(['gpu-box', 'build.server', 'a', 'host_01', 'A'.repeat(64)])(
      'accepts %s',
      (alias) => {
        expect(MachinesAddParamsSchema.safeParse({ alias }).success).toBe(true);
      },
    );

    it.each([
      '-oProxyCommand=touch /tmp/x',
      '-p',
      '',
      '.hidden',
      'host name',
      'host;rm',
      'user@host',
      'A'.repeat(65),
    ])('rejects %j', (alias) => {
      expect(MACHINE_SSH_ALIAS_PATTERN.test(alias)).toBe(false);
      expect(MachinesAddParamsSchema.safeParse({ alias }).success).toBe(false);
    });
  });

  it('accepts any bounded pairing code with an explicit selection', () => {
    const params = {
      machineId: 'm1',
      revision: 0,
      selection: { mode: 'selected', workspaceIds: ['ws_0123456789ab'] },
    };
    expect(
      MachinesPairParamsSchema.safeParse({
        ...params,
        code: 'not a code',
      }).success,
    ).toBe(true);
    expect(
      MachinesPairParamsSchema.safeParse({ ...params, code: '' }).success,
    ).toBe(false);
    expect(
      MachinesPairParamsSchema.safeParse({
        machineId: 'm1',
        code: 'X'.repeat(33),
      }).success,
    ).toBe(false);
  });

  it('requires a non-negative integer afterSeq for replay', () => {
    const base = { machineId: 'm1', sessionId: 's1' };
    expect(
      MachinesSessionReplayParamsSchema.safeParse({ ...base, afterSeq: 0 })
        .success,
    ).toBe(true);
    for (const afterSeq of [-1, 1.5, '3', undefined]) {
      expect(
        MachinesSessionReplayParamsSchema.safeParse({ ...base, afterSeq })
          .success,
      ).toBe(false);
    }
  });

  it('bounds prompts on start and continue', () => {
    const long = 'p'.repeat(MACHINE_PROMPT_MAX_LENGTH + 1);
    expect(
      MachinesSessionStartParamsSchema.safeParse({
        machineId: 'm1',
        workspaceId: 'w1',
        prompt: 'hi',
      }).success,
    ).toBe(true);
    expect(
      MachinesSessionStartParamsSchema.safeParse({
        machineId: 'm1',
        workspaceId: 'w1',
        prompt: long,
      }).success,
    ).toBe(false);
    expect(
      MachinesSessionContinueParamsSchema.safeParse({
        machineId: 'm1',
        sessionId: 's1',
        prompt: '',
      }).success,
    ).toBe(false);
  });

  it('offers allow and deny only for permission answers', () => {
    const base = { machineId: 'm1', sessionId: 's1', requestId: 'r1' };
    expect(
      MachinesPermissionRespondParamsSchema.safeParse({
        ...base,
        decision: 'allow',
      }).success,
    ).toBe(true);
    expect(
      MachinesPermissionRespondParamsSchema.safeParse({
        ...base,
        decision: 'always_allow',
      }).success,
    ).toBe(false);
  });

  it('registers both push message types with typed payloads', () => {
    expect(MESSAGE_TYPES.MACHINES_EVENT).toBe('machines:event');
    expect(MESSAGE_TYPES.MACHINES_STATE).toBe('machines:state');

    const event: MessagePayloadMap['machines:event'] = {
      machineId: 'm1',
      sessionId: 's1',
      epoch: 'e1',
      seq: 1,
      type: 'chat:chunk',
      payload: {},
    } satisfies MachinesEventPayload;
    const state: MessagePayloadMap['machines:state'] = {
      machineId: 'm1',
      state: 'version-mismatch',
      versions: {
        local: { ptahVersion: '1.0.0', protocol: { min: 1, max: 1 } },
        remote: { ptahVersion: '2.0.0', protocol: { min: 2, max: 2 } },
      },
    } satisfies MachinesStatePayload;
    expect(event.seq).toBe(1);
    expect(MACHINE_CONNECTION_STATES).toContain(state.state);
  });

  it('carries only a closed, optional state reason', () => {
    const withReason: MachinesStatePayload = {
      machineId: 'm1',
      state: 'unpaired',
      reason: 'worker-identity-changed',
    };
    const withoutReason: MachinesStatePayload = {
      machineId: 'm1',
      state: 'offline',
    };
    const reasons: readonly MachineStateReason[] = MACHINE_STATE_REASONS;
    expect(reasons).toEqual([
      'worker-identity-changed',
      're-pair-required',
      'session-reattach-failed',
    ]);
    expect(MACHINE_STATE_REASONS).toContain(withReason.reason);
    expect(withoutReason.reason).toBeUndefined();
    // @ts-expect-error free-form worker text is not a MachineStateReason
    const freeForm: MachineStateReason = 'A different worker answers on host';
    expect(MACHINE_STATE_REASONS).not.toContain(freeForm);
  });

  it('adds the remote-machine error codes', () => {
    const codes: RpcUserErrorCode[] = [
      'SESSION_DRIVEN_ELSEWHERE',
      'SESSION_DRIVER_LOCK_UNAVAILABLE',
      'MACHINE_UNREACHABLE',
      'MACHINE_VERSION_MISMATCH',
      'MACHINE_NOT_FOUND_OR_FORBIDDEN',
      'MACHINE_PAIRING_REJECTED',
    ];
    expect(new Set(codes).size).toBe(6);
  });
});

describe('prepared machine security contracts', () => {
  const workspaceIds = ['ws_0123456789ab'];
  const profile = {
    preset: 'strict',
    overrides: { workspaceAccess: 'read-write' },
  };
  const draft = { draftId: 'draft-1', revision: 0 };
  const machine = { machineId: 'm1', revision: 1 };
  const selection = { mode: 'all', inventoryId: 'inventory-1', workspaceIds };

  it('accepts a proposed profile only on a saved-machine host-key observation', () => {
    for (const params of [
      draft,
      machine,
      { ...machine, proposedProfile: profile },
    ])
      expect(MachinesHostKeyObserveParamsSchema.parse(params)).toEqual(params);

    for (const params of [
      { ...draft, proposedProfile: profile },
      { ...machine, ...draft, proposedProfile: profile },
      { ...machine, proposedProfile: { ...profile, unexpected: true } },
      { ...machine, proposedProfile: { ...profile, preset: 'unknown' } },
    ])
      expect(MachinesHostKeyObserveParamsSchema.safeParse(params).success).toBe(
        false,
      );
  });

  it('accepts canonical paste proof only for a paste policy with an observation', () => {
    const expectedFingerprint = 'SHA256:' + 'A'.repeat(43);
    const apply = { ...machine, profile, observationId: 'check-1' };
    expect(
      MachinesProfileApplyParamsSchema.parse({
        ...apply,
        expectedFingerprint: ' ' + expectedFingerprint + '\n',
      }),
    ).toEqual({ ...apply, expectedFingerprint });

    for (const params of [
      { ...machine, profile, expectedFingerprint },
      { ...apply, expectedFingerprint: expectedFingerprint + '=' },
      {
        ...apply,
        profile: { ...profile, overrides: { hostKey: 'confirm' } },
        expectedFingerprint,
      },
    ])
      expect(MachinesProfileApplyParamsSchema.safeParse(params).success).toBe(
        false,
      );

    const mismatch = { status: 'fingerprint-mismatch' };
    expect(MachinesProfileApplyResultSchema.parse(mismatch)).toEqual(mismatch);
    expect(
      MachinesProfileApplyResultSchema.safeParse({
        ...mismatch,
        expectedFingerprint,
      }).success,
    ).toBe(false);
  });

  it('round-trips draft, add, pairing and profile apply requests', () => {
    const draftUpdate = { ...draft, alias: 'server', profile };
    expect(MachinesDraftUpdateParamsSchema.parse(draftUpdate)).toEqual(
      draftUpdate,
    );
    expect(
      MachineDraftSchema.parse({ ...draftUpdate, machineId: 'm1' }),
    ).toEqual({
      ...draftUpdate,
      machineId: 'm1',
    });
    expect(MachinesProfileAddParamsSchema.parse({ alias: 'server' })).toEqual({
      alias: 'server',
    });
    expect(
      MachinesProfileAddParamsSchema.parse({ alias: 'server', draft }),
    ).toEqual({ alias: 'server', draft });
    const assisted = { ...machine, draft, selection };
    expect(MachinesProfilePairViaSshParamsSchema.parse(assisted)).toEqual(
      assisted,
    );
    expect(
      MachinesProfilePairParamsSchema.parse({ ...assisted, code: '123456' }),
    ).toEqual({
      ...assisted,
      code: '123456',
    });
    expect(
      MachinesProfileApplyParamsSchema.parse({ ...machine, profile }),
    ).toEqual({ ...machine, profile });
  });

  it('uses the profile-aware schemas on the active request surface', () => {
    const assisted = {
      ...machine,
      draft,
      selection,
      acknowledgePlaintext: true,
    };
    const requests = {
      'machines:add': { alias: 'server', draft },
      'machines:pair': { ...assisted, code: '123456' },
      'machines:pairViaSsh': assisted,
      'machines:remove': { ...machine, mode: 'local-only' },
      'machines:draft.create': { alias: 'server', profile },
      'machines:draft.update': { ...draft, alias: 'server', profile },
      'machines:draft.cancel': draft,
      'machines:draft.save': draft,
      'machines:hostKey.observe': machine,
      'machines:hostKey.confirm': { target: draft, observationId: 'check' },
      'machines:tunnel.install': { ...draft, operationId: 'op' },
      'machines:tunnel.cleanup': {
        target: { machineId: 'm1', orphaned: true },
        operationId: 'op',
      },
      'machines:inventory': draft,
      'machines:storage.preflight': draft,
      'machines:profile.apply': { ...machine, profile },
    } as const;
    for (const method of Object.keys(requests) as (keyof typeof requests)[]) {
      const schema = MACHINES_RPC_PARAMS_SCHEMAS[method];
      expect(schema.parse(requests[method])).toEqual(requests[method]);
      expect(
        schema.safeParse({ ...requests[method], token: 'secret' }).success,
      ).toBe(false);
    }
    expect(
      MACHINES_RPC_PARAMS_SCHEMAS['machines:pair'].safeParse({
        ...machine,
        code: '123456',
      }).success,
    ).toBe(false);
    expect(
      MACHINES_RPC_PARAMS_SCHEMAS['machines:pairViaSsh'].safeParse(machine)
        .success,
    ).toBe(false);
    expect(
      MACHINES_RPC_PARAMS_SCHEMAS['machines:tunnel.cleanup'].safeParse({
        operationId: 'op',
        target: { ...machine, orphaned: true },
      }).success,
    ).toBe(false);
  });

  it('rejects malformed drafts, revisions and profiles', () => {
    for (const revision of [
      -1,
      1.5,
      '1',
      Number.MAX_SAFE_INTEGER + 1,
      undefined,
    ]) {
      expect(
        MachinesDraftUpdateParamsSchema.safeParse({
          ...draft,
          revision,
          alias: 'server',
          profile,
        }).success,
      ).toBe(false);
    }
    for (const invalid of [
      { preset: 'custom', overrides: {} },
      { ...profile, overrides: { workspaceAccess: 'write-only' } },
      { ...profile, overrides: { unexpected: true } },
      { ...profile, unexpected: true },
    ]) {
      expect(
        MachinesProfileApplyParamsSchema.safeParse({
          ...machine,
          profile: invalid,
        }).success,
      ).toBe(false);
    }
    expect(
      MachinesProfileAddParamsSchema.safeParse({
        alias: 'server',
        draft: { ...draft, alias: 'other' },
      }).success,
    ).toBe(false);
    expect(
      MachinesHostKeyConfirmParamsSchema.safeParse({
        target: { ...draft, ...machine },
        observationId: 'check-1',
      }).success,
    ).toBe(false);
  });

  it('requires an explicit nonempty set of unique canonical workspace IDs', () => {
    for (const invalid of [
      undefined,
      { mode: 'selected', workspaceIds: [] },
      { mode: 'selected', workspaceIds: ['/home/user/project'] },
      { mode: 'selected', workspaceIds: [...workspaceIds, ...workspaceIds] },
      { mode: 'all', workspaceIds },
      { ...selection, extra: true },
    ]) {
      expect(MachinePairingSelectionSchema.safeParse(invalid).success).toBe(
        false,
      );
      expect(
        MachinesProfilePairViaSshParamsSchema.safeParse({
          ...machine,
          selection: invalid,
        }).success,
      ).toBe(false);
    }
    expect(MachinePairingSelectionSchema.parse(selection)).toEqual(selection);
    const workspace = {
      workspaceId: workspaceIds[0],
      path: '/workspace',
      name: 'Project',
    };
    const inventory = {
      ...draft,
      status: 'available',
      inventoryId: 'inventory-1',
      workspaces: [workspace],
    };
    expect(MachinesInventoryResultSchema.parse(inventory)).toEqual(inventory);
    expect(
      MachinesInventoryResultSchema.safeParse({
        ...inventory,
        workspaces: [workspace, workspace],
      }).success,
    ).toBe(false);
  });

  it('reports actual cleanup, revocation and storage outcomes without credentials', () => {
    const cleanup = { status: 'pending', operationId: 'op-1' };
    const tunnel = { status: 'failed', reason: 'verification-failed', cleanup };
    expect(MachinesTunnelInstallResultSchema.parse(tunnel)).toEqual(tunnel);
    expect(
      MachinesTunnelInstallResultSchema.safeParse({
        ...tunnel,
        privateKey: 'secret',
      }).success,
    ).toBe(false);
    expect(
      MachinesTunnelInstallResultSchema.safeParse({
        ...tunnel,
        cleanup: { ...cleanup, stderr: 'raw' },
      }).success,
    ).toBe(false);

    const rejected = {
      status: 'rejected-grant',
      reason: 'workspace-mismatch',
      expectedWorkspaceIds: workspaceIds,
      grantedWorkspaceIds: [...workspaceIds, 'ws_1123456789ab'],
      compensation: {
        remoteRevocation: { status: 'failed', tokenId: 'public-id' },
        localCleanup: 'removed',
      },
    };
    expect(MachinesProfilePairResultSchema.parse(rejected)).toEqual(rejected);
    for (const extra of [
      { token: 'secret' },
      { code: 'secret' },
      { stderr: 'raw' },
    ]) {
      expect(
        MachinesProfilePairResultSchema.safeParse({ ...rejected, ...extra })
          .success,
      ).toBe(false);
    }
    const removed = {
      status: 'removed',
      hadCredential: true,
      revokeAttempted: false,
      revokedOnWorker: false,
      remoteRevocation: 'not-attempted',
      tunnelCleanup: cleanup,
    };
    expect(MachinesProfileRemoveResultSchema.parse(removed)).toEqual(removed);
    const storage = {
      keyring: 'available',
      credentialStorage: 'plaintext',
      decision: 'blocked',
    };
    expect(MachinesStoragePreflightResultSchema.parse(storage)).toEqual(
      storage,
    );
  });

  it('validates independent security states and rejects credential fields in pushes', () => {
    const security = {
      revision: 2,
      profileState: 'configured',
      profile,
      pairing: 'paired',
      trust: 'changed',
      tunnel: 'verified',
      keyring: 'unknown',
      credentialStorage: 'keyring',
    };
    const push = { machineId: 'm1', state: 'offline', security };
    expect(MachinesStatePayloadSchema.parse(push)).toEqual(push);
    expect(
      MachinesStatePayloadSchema.safeParse({
        ...push,
        versions: {
          local: { ptahVersion: '2.0.0', protocol: { min: 3, max: 2 } },
        },
      }).success,
    ).toBe(false);
    expect(MachinesSecurityStatePayloadSchema.parse(push)).toEqual(push);
    for (const extra of [
      { token: 'secret' },
      { code: 'secret' },
      { privateKey: 'secret' },
      { stderr: 'raw' },
    ]) {
      expect(
        MachinesSecurityStatePayloadSchema.safeParse({ ...push, ...extra })
          .success,
      ).toBe(false);
      expect(
        MachinesSecurityStatePayloadSchema.safeParse({
          ...push,
          security: { ...security, ...extra },
        }).success,
      ).toBe(false);
    }
    expect(
      MachinesSecurityStatePayloadSchema.safeParse({
        ...push,
        security: { ...security, revision: -1 },
      }).success,
    ).toBe(false);
    expect(
      MachinesSecurityStatePayloadSchema.safeParse({
        ...push,
        security: { ...security, profile: undefined },
      }).success,
    ).toBe(false);
  });
});
