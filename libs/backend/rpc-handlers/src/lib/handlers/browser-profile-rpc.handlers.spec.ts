jest.mock('../../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  BUNDLE_DIR: '',
  resolveWasmPath: (filename: string) => filename,
}));

import 'reflect-metadata';
import { container } from 'tsyringe';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import {
  ALLOWED_METHOD_PREFIXES,
  RpcUserError,
  TOKENS,
} from '@ptah-extension/vscode-core';
import type { BrowserPolicyView } from '@ptah-extension/shared';
import { runWithRpcSource, type RpcSource } from '../remote-access';
import type { IBrowserProfileAdmin } from './browser-profile-admin.port';
import { BrowserProfileRpcHandlers } from './browser-profile-rpc.handlers';

type Method = (params: unknown) => Promise<unknown>;

const KIND = {
  access: { profile: '', maxCapability: 'read' },
  approval: { clickType: 'always', evaluate: 'always' },
} as const;
const POLICY: BrowserPolicyView = {
  enabled: true,
  profiles: ['work'],
  chromePath: '',
  auditRetentionDays: 30,
  profile: {
    work: {
      readOrigins: ['https://a.com'],
      actOrigins: [],
      evaluateOrigins: [],
      allowDownloads: false,
    },
  },
  access: { main: KIND.access, child: KIND.access, unattended: KIND.access },
  approval: {
    main: KIND.approval,
    child: KIND.approval,
    unattended: KIND.approval,
  },
};
const VALID: Record<string, unknown> = {
  'browserProfile:getState': {},
  'browserProfile:save': { policy: POLICY, seenFingerprint: 'f' },
  'browserProfile:confirmPending': { seenFingerprint: 'f' },
  'browserProfile:discardPending': { seenFingerprint: 'f' },
  'browserProfile:revoke': {},
  'browserProfile:signIn': { profileId: 'work' },
  'browserProfile:erase': { profileId: 'work' },
};

function setup() {
  const methods = new Map<string, Method>();
  const ok = () => jest.fn(async () => ({ success: true }));
  const admin = {
    getState: ok(),
    save: ok(),
    confirmPending: ok(),
    discardPending: ok(),
    revoke: ok(),
    signIn: ok(),
    erase: ok(),
  };
  const logger = { error: jest.fn() };
  new BrowserProfileRpcHandlers(
    logger as unknown as Logger,
    {
      registerMethod: (name: string, fn: Method) => methods.set(name, fn),
    } as unknown as RpcHandler,
    admin as unknown as IBrowserProfileAdmin,
  ).register();
  const call = (
    name: string,
    params: unknown,
    source: RpcSource = { kind: 'desktop' },
  ) =>
    runWithRpcSource(source, async () => {
      const method = methods.get(name);
      if (!method) throw new Error(`${name} is not registered`);
      return method(params);
    });
  const calls = () =>
    Object.values(admin).flatMap((method) => method.mock.calls);
  return { methods, admin, logger, call, calls };
}

describe('BrowserProfileRpcHandlers', () => {
  it('still registers when the host could not build the profiles', async () => {
    const methods = new Map<string, Method>();
    const child = container.createChildContainer();
    child.register(TOKENS.LOGGER, { useValue: { error: jest.fn() } });
    child.register(TOKENS.RPC_HANDLER, {
      useValue: {
        registerMethod: (name: string, fn: Method) => methods.set(name, fn),
      },
    });
    child.resolve(BrowserProfileRpcHandlers).register();
    for (const [name, params] of Object.entries(VALID)) {
      const result = runWithRpcSource({ kind: 'desktop' }, async () =>
        methods.get(name)?.(params),
      );
      await expect(result).resolves.toEqual({
        success: false,
        error: expect.stringContaining('not available'),
      });
    }
  });

  it('registers its seven methods under an allowed prefix', () => {
    const { methods } = setup();
    expect([...methods.keys()]).toEqual([...BrowserProfileRpcHandlers.METHODS]);
    expect(methods.size).toBe(7);
    expect(ALLOWED_METHOD_PREFIXES).toContain('browserProfile:');
  });

  it.each(Object.entries(VALID))(
    '%s runs for the desktop',
    async (name, params) => {
      const t = setup();
      await expect(t.call(name, params)).resolves.toEqual({ success: true });
      expect(t.calls()).toHaveLength(1);
    },
  );

  it.each(Object.entries(VALID))(
    '%s refuses a remote and an unknown source',
    async (name, params) => {
      const t = setup();
      await expect(
        t.call(name, params, { kind: 'remote', deviceId: 'd', clientId: 'c' }),
      ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
      // No RPC dispatch around the call: an internal caller.
      await expect(t.methods.get(name)?.(params)).rejects.toBeInstanceOf(
        RpcUserError,
      );
      expect(t.calls()).toEqual([]);
    },
  );

  it.each<[string, unknown]>([
    ['browserProfile:getState', { extra: 1 }],
    ['browserProfile:revoke', { profileId: 'work' }],
    ['browserProfile:confirmPending', {}],
    ['browserProfile:discardPending', { seenFingerprint: '' }],
    ['browserProfile:signIn', { profileId: '../x' }],
    ['browserProfile:erase', { profileId: '' }],
    ['browserProfile:erase', { profileId: '..' }],
    ['browserProfile:erase', { profileId: 'a/b' }],
    ['browserProfile:erase', { profileId: ['work'] }],
    ['browserProfile:save', { policy: POLICY }],
    [
      'browserProfile:save',
      { policy: { ...POLICY, enabled: 'true' }, seenFingerprint: 'f' },
    ],
    [
      'browserProfile:save',
      { policy: { ...POLICY, unknown: 1 }, seenFingerprint: 'f' },
    ],
    [
      'browserProfile:save',
      { policy: { ...POLICY, access: {} }, seenFingerprint: 'f' },
    ],
    [
      'browserProfile:save',
      { policy: POLICY, seenFingerprint: 'f', confirmedWidenings: 'all' },
    ],
  ])('%s refuses invalid params %#', async (name, params) => {
    const t = setup();
    await expect(t.call(name, params)).rejects.toMatchObject({
      errorCode: 'INVALID_PARAMS',
    });
    expect(t.calls()).toEqual([]);
  });

  it('passes the confirmed sentences on unchanged', async () => {
    const t = setup();
    const params = {
      policy: POLICY,
      seenFingerprint: 'f',
      confirmedWidenings: ['Main chat can use the profile "work".'],
    };
    await t.call('browserProfile:save', params);
    expect(t.admin.save).toHaveBeenCalledWith(params);
  });

  it('logs an unexpected failure and keeps its text inside', async () => {
    const t = setup();
    t.admin.revoke.mockRejectedValue(new Error('/home/me/secret'));
    const result = await t.call('browserProfile:revoke', {});
    expect(result).toMatchObject({ success: false });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(t.logger.error).toHaveBeenCalled();
  });
});
