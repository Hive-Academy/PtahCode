import {
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PREFIX,
  RPC_METHOD_NAMES,
  type RpcMethodName,
} from '@ptah-extension/shared';
import {
  REMOTE_METHOD_POLICIES,
  REMOTE_PERMISSION_CEILING,
  remotePolicyOf,
} from './remote-capability-registry';
import { agentSetConfigRule, permissionResponseRule } from './remote-param-rules';

describe('remote capability registry', () => {
  it('contains exactly the shared RPC catalog and is frozen', () => {
    expect(Object.keys(REMOTE_METHOD_POLICIES).sort()).toEqual(
      [...RPC_METHOD_NAMES].sort(),
    );
    expect(Object.isFrozen(REMOTE_METHOD_POLICIES)).toBe(true);
    expect(Object.values(REMOTE_METHOD_POLICIES).every(Object.isFrozen)).toBe(true);
    expect(REMOTE_PERMISSION_CEILING).toBe('auto-edit');
  });

  it('reserves desktop-admin for exactly the remote administration RPCs', () => {
    const admin = RPC_METHOD_NAMES.filter(
      (method) => remotePolicyOf(method).policy === 'desktop-admin',
    );
    expect(admin.sort()).toEqual([...REMOTE_ACCESS_RPC_METHOD_NAMES].sort());
    expect(admin.every((method) => method.startsWith(REMOTE_ACCESS_RPC_PREFIX))).toBe(true);
    expect(remotePolicyOf('agent:e2eSeedPermission')).toEqual({ policy: 'host-only' });
  });

  it('declares exactly the five browser alternatives', () => {
    const alternatives = {
      'file:pick': 'upload',
      'file:pick-images': 'upload',
      'file:save-dialog': 'download',
      'artifacts:openLink': 'new-tab',
      'workspace:addFolder': 'known-workspaces',
    };
    const browserMethods = RPC_METHOD_NAMES.filter((method) => {
      const row = remotePolicyOf(method);
      return row.policy === 'remote-fallback' && row.via === 'browser';
    });
    expect(browserMethods.sort()).toEqual(Object.keys(alternatives).sort());
    for (const [method, fallback] of Object.entries(alternatives)) {
      expect(remotePolicyOf(method as RpcMethodName)).toEqual({
        policy: 'remote-fallback',
        via: 'browser',
        fallback,
      });
    }
  });

  it('keeps the existing policies until response redactions are installed', () => {
    expect(remotePolicyOf('auth:getAuthStatus')).toEqual({ policy: 'host-only' });
    expect(remotePolicyOf('auth:getApiKeyStatus')).toEqual({ policy: 'host-only' });
    expect(remotePolicyOf('git:remotes')).toEqual({ policy: 'shared' });
    expect(remotePolicyOf('chat:queued-list')).toEqual({ policy: 'shared' });
  });

  it('attaches the parameter rules to their shared methods', () => {
    expect(remotePolicyOf('agent:setConfig')).toEqual({
      policy: 'shared',
      params: agentSetConfigRule,
    });
    expect(remotePolicyOf('agent:permissionResponse')).toEqual({
      policy: 'shared',
      params: permissionResponseRule,
    });
  });

  it.each(['missing:method', 'constructor', '__proto__', 'toString'])(
    'fails closed for %s even if inherited',
    (name) => {
      expect(remotePolicyOf(name as RpcMethodName)).toEqual({ policy: 'host-only' });
    },
  );
});
