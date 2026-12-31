import 'reflect-metadata';

// The RPC barrel loads VS Code and an import.meta-based AST loader outside this test.
jest.mock('vscode', () =>
  jest.requireActual('../../../../../../__mocks__/vscode'),
);
jest.mock(
  '../../../../workspace-intelligence/src/ast/wasm-bundle-dir',
  () => ({}),
);

import {
  PERMISSION_BEARING_METHODS,
  REMOTE_GUARDED_CONTENT_METHODS,
} from '@ptah-extension/rpc-handlers';
import {
  BROWSER_FALLBACK_METHOD_NAMES,
  HOOK_OUTPUT_TRUNCATED_NOTE,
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
import { REMOTE_CONTENT_CLASSIFICATION } from './remote-content-classification';
import {
  agentSetConfigRule,
  permissionResponseRule,
  settingsGetRule,
  settingsSetRule,
} from './remote-param-rules';
import {
  HOOK_OUTPUT_WITHHELD_NOTE,
  redactApiKeyStatus,
  redactAuthStatus,
  redactCustomProviderEntry,
  redactGitRemotes,
  redactQueuedList,
  redactQueuedMessageBody,
} from './remote-redactions';

import { checkRemoteRpc } from './remote-rpc-gate';

describe('remote capability registry', () => {
  it.each(['read', 'models', 'save', 'withdraw'])(
    'allows remote Pi settings %s',
    (action) => {
      expect(checkRemoteRpc('provider:piSettings', { action })).toMatchObject({
        allow: true,
      });
    },
  );

  it.each([
    'auth:setApiKey',
    'auth:deleteStoredKey',
    'auth:activateSavedCodexKey',
    'auth:setCodexActiveAccountConsent',
    'llm:setProviderBaseUrl',
    'embedder:key',
    'voice:setApiKey',
    'webSearch:setApiKey',
    'review:setBotToken',
    'ptahCli:update',
  ] as const)('opens %s to a paired device', (method) => {
    expect(remotePolicyOf(method).policy).toBe('shared');
  });

  it.each([
    'auth:codexLogin',
    'agent:openCliSignIn',
    'provider:startAccountSignIn',
  ] as const)('keeps %s host-only', (method) => {
    expect(remotePolicyOf(method).policy).toBe('host-only');
  });

  it('keeps every Space method host-only', () => {
    const methods = RPC_METHOD_NAMES.filter((method) =>
      method.startsWith('space:'),
    );
    expect(methods).toEqual([
      'space:listConnections',
      'space:saveConnection',
      'space:removeConnection',
      'space:list',
      'space:open',
      'space:appRequest',
      'space:close',
      'space:reportState',
      'space:bindSession',
      'space:navigateResult',
    ]);
    for (const method of methods) {
      expect(remotePolicyOf(method).policy).toBe('host-only');
      expect(checkRemoteRpc(method, {})).toMatchObject({
        allow: false,
        errorCode: 'HOST_ONLY',
      });
    }
  });

  it('denies machines:chat to a remote browser', () => {
    expect(remotePolicyOf('machines:chat')).toEqual({ policy: 'host-only' });
    expect(checkRemoteRpc('machines:chat', {})).toMatchObject({
      allow: false,
      errorCode: 'HOST_ONLY',
    });
  });

  it('contains exactly the shared RPC catalog and is frozen', () => {
    expect(Object.keys(REMOTE_METHOD_POLICIES).sort()).toEqual(
      [...RPC_METHOD_NAMES].sort(),
    );
    expect(Object.isFrozen(REMOTE_METHOD_POLICIES)).toBe(true);
    expect(Object.values(REMOTE_METHOD_POLICIES).every(Object.isFrozen)).toBe(
      true,
    );
    expect(REMOTE_PERMISSION_CEILING).toBe('yolo');
  });

  it('reserves desktop-admin for exactly the remote administration RPCs', () => {
    const admin = RPC_METHOD_NAMES.filter(
      (method) => remotePolicyOf(method).policy === 'desktop-admin',
    );
    expect(admin.sort()).toEqual(
      REMOTE_ACCESS_RPC_METHOD_NAMES.filter(
        (method) =>
          method !== 'remoteAccess:disable' &&
          method !== 'remoteAccess:signOutAllDevices',
      ).sort(),
    );
    expect(
      admin.every((method) => method.startsWith(REMOTE_ACCESS_RPC_PREFIX)),
    ).toBe(true);
    expect(remotePolicyOf('agent:e2eSeedPermission')).toEqual({
      policy: 'host-only',
    });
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
    // Guards the frontend's degraded-snapshot fallback set against drifting
    // from the registry: both import BROWSER_FALLBACK_METHOD_NAMES.
    expect(browserMethods.sort()).toEqual(
      [...BROWSER_FALLBACK_METHOD_NAMES].sort(),
    );
    for (const [method, fallback] of Object.entries(alternatives)) {
      expect(remotePolicyOf(method as RpcMethodName)).toEqual({
        policy: 'remote-fallback',
        via: 'browser',
        fallback,
      });
    }
  });

  it.each([
    ['auth:getAuthStatus', redactAuthStatus],
    ['auth:getApiKeyStatus', redactApiKeyStatus],
    ['agent:getQueuedMessageBody', redactQueuedMessageBody],
    ['chat:queued-list', redactQueuedList],
    ['git:remotes', redactGitRemotes],
    ['provider:addCustomEntry', redactCustomProviderEntry],
    ['provider:updateCustomEntry', redactCustomProviderEntry],
  ] as const)('redacts remote responses for %s', (method, redact) => {
    expect(remotePolicyOf(method)).toEqual({
      policy: 'remote-fallback',
      via: 'redacted',
      redact,
    });
  });

  it('keeps settings:import as the only host-only permission-bearing method', () => {
    const reachable = RPC_METHOD_NAMES.filter((method) => {
      const row = remotePolicyOf(method);
      return (
        row.policy === 'shared' ||
        (row.policy === 'remote-fallback' && row.via === 'redacted')
      );
    });
    const permitted = PERMISSION_BEARING_METHODS.filter((method) =>
      reachable.includes(method),
    );
    expect(permitted.sort()).toEqual(
      [
        'agent:setConfig',
        'config:autopilot-toggle',
        'config:model-set',
        'settings:set',
      ].sort(),
    );
    for (const method of PERMISSION_BEARING_METHODS) {
      if (!reachable.includes(method)) {
        expect(remotePolicyOf(method)).toEqual({ policy: 'host-only' });
      }
    }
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
    expect(remotePolicyOf('settings:get')).toEqual({
      policy: 'shared',
      params: settingsGetRule,
    });
    expect(remotePolicyOf('settings:set')).toEqual({
      policy: 'shared',
      params: settingsSetRule,
    });
  });

  it('keeps settings export and import on the desktop', () => {
    for (const method of ['settings:export', 'settings:import'] as const) {
      expect(remotePolicyOf(method)).toEqual({ policy: 'host-only' });
    }
  });

  it.each(['missing:method', 'constructor', '__proto__', 'toString'])(
    'fails closed for %s even if inherited',
    (name) => {
      expect(remotePolicyOf(name as RpcMethodName)).toEqual({
        policy: 'host-only',
      });
    },
  );

  it('classifies every remote-reachable method with no extra or missing keys', () => {
    const reachable = Object.entries(REMOTE_METHOD_POLICIES)
      .filter(
        ([, row]) =>
          row.policy === 'shared' ||
          (row.policy === 'remote-fallback' && row.via === 'redacted'),
      )
      .map(([method]) => method)
      .sort();
    expect(Object.keys(REMOTE_CONTENT_CLASSIFICATION).sort()).toEqual(
      reachable,
    );
  });

  it('matches file-content and file-content-list classes to guarded content methods', () => {
    const fileContentMethods = Object.entries(REMOTE_CONTENT_CLASSIFICATION)
      .filter(
        ([, kind]) => kind === 'file-content' || kind === 'file-content-list',
      )
      .map(([method]) => method)
      .sort();
    expect(fileContentMethods).toEqual(
      [...REMOTE_GUARDED_CONTENT_METHODS].sort(),
    );
  });

  it('lists every method that returns fields parsed from checked files', () => {
    expect(
      Object.entries(REMOTE_CONTENT_CLASSIFICATION)
        .filter(([, kind]) => kind === 'file-metadata')
        .map(([method]) => method)
        .sort(),
    ).toEqual([
      'autocomplete:agents',
      'autocomplete:commands',
      'tasks:board',
      'tasks:gitReconcileReport',
      'tasks:list',
      'tasks:rows',
      'tasks:sweepFinished',
      'tasks:updateMetadata',
      'tasks:updateStatus',
    ]);
  });
});

it('classifies the synchronous worktree path reply as names-only', () => {
  expect(REMOTE_CONTENT_CLASSIFICATION['git:addWorktree']).toBe('names-only');
});

it.each([
  'git:push',
  'git:commit',
  'git:addWorktree',
  'git:operationContinue',
] as const)('cleans diagnostics of %s', (method) => {
  const gate = checkRemoteRpc(method, {});
  expect(gate.allow).toBe(true);
  if (!gate.allow || !gate.redact) throw new Error('Missing Git redaction');
  const result = gate.redact({
    success: false,
    error: 'https://user:canary-password@example.test/repo',
    hookOutput: 'lint failed, token=canary-token',
    subject: 'token=canary-subject',
    commitHash: 'a'.repeat(40),
  });
  expect(result).toMatchObject({ commitHash: 'a'.repeat(40) });
  expect(JSON.stringify(result)).not.toContain('canary');
  expect(result).toMatchObject({
    hookOutput: expect.stringContaining('lint failed'),
  });
});

describe('a hook output', () => {
  const note = HOOK_OUTPUT_TRUNCATED_NOTE;
  it.each([
    ['a cut value', 'nary-token\nlint failed\n'],
    ['a value on the line after its cut name', '\n  canary-token\n'],
    ['a long quoted value', `${'.'.repeat(5000)}\ncanary"\nlint failed\n`],
    [
      'a value that a mask moves',
      `${'.'.repeat(4089)} pwd=x\ncanary"\n${'-'.repeat(5000)}\n`,
    ],
  ])('is withheld when the host shortened it: %s', (_n, rest) => {
    expect(shownToDevice(note + rest)).toBe(HOOK_OUTPUT_WITHHELD_NOTE);
  });
  it('stays complete when a hook prints a similar line itself', () => {
    const text = '[Earlier output truncated; see lint.log]\nlint failed\n';
    expect(shownToDevice(text)).toBe(text);
  });
  function shownToDevice(hookOutput: string): string {
    const gate = checkRemoteRpc('git:commit', {});
    if (!gate.allow || !gate.redact) throw new Error('Missing Git redaction');
    const result = gate.redact({ success: false, hookOutput });
    return (result as { hookOutput: string }).hookOutput;
  }
});
