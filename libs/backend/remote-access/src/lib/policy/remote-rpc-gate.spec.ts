import { REMOTE_ACCESS_RPC_METHOD_NAMES } from '@ptah-extension/shared';
import {
  checkRemoteRpc,
  isSafeRemoteId,
  REMOTE_HOST_ONLY_METHODS,
} from './remote-rpc-gate';
it('rejects unknown names before admin prefix checking without echo', () =>
  expect(checkRemoteRpc('remoteAccess:unknown', {})).toEqual({
    allow: false,
    reason: 'unknown-method',
  }));
it.each(REMOTE_ACCESS_RPC_METHOD_NAMES)('blocks %s', (method) =>
  expect(checkRemoteRpc(method, {})).toMatchObject({
    allow: false,
    errorCode: 'REMOTE_FORBIDDEN',
  }),
);
it.each([
  'settings:export',
  'settings:import',
  'quality:export',
  'enhancedPrompts:download',
  'file:save-dialog',
  'workspace:addFolder',
  'file:pick',
  'file:pick-images',
  'artifacts:openLink',
  'db:openBindingFolder',
  'mcpDirectory:connectOAuth',
  'auth:codexLogin',
  'agent:openCliSignIn',
  'provider:startAccountSignIn',
  'editor:openFile',
  'editor:openWorkspace',
  'editor:openMerge',
  'displayWindow:open',
  'displayWindow:close',
  'gitWindow:open',
  'gitWindow:close',
  'command:execute',
])('keeps %s on desktop', (method) => {
  expect(REMOTE_HOST_ONLY_METHODS.size).toBe(22);
  expect(checkRemoteRpc(method, {})).toEqual({
    allow: false,
    errorCode: 'HOST_ONLY',
    method,
    error: 'This action works only on the desktop.',
  });
});
it('refuses either auto-approval write including false', () => {
  for (const method of ['settings:set', 'agent:setConfig']) {
    expect(
      checkRemoteRpc(method, {
        key: 'agentOrchestration.codexAutoApprove',
        codexAutoApprove: false,
      }),
    ).toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(checkRemoteRpc(method, null)).toMatchObject({ allow: true });
  }
});
it.each([
  'abcdefab-1234-4567-8abc-abcdefabcdef',
  '12345678-abcd-4abc-8abc-abcdefabcdef',
  'abcd-1234',
  'ptr1.ABCDEFGH1234.' + 'a'.repeat(43),
  'x'.repeat(128),
])('accepts structural ID %s', (requestId) =>
  expect(
    checkRemoteRpc('agent:permissionResponse', { requestId }),
  ).toMatchObject({ allow: true }),
);
it.each([undefined, '', 1, 'bad id', 'x'.repeat(129)])(
  'rejects malformed prompt IDs %s',
  (requestId) => {
    expect(isSafeRemoteId(requestId)).toBe(false);
    expect(
      checkRemoteRpc('agent:permissionResponse', { requestId }),
    ).toMatchObject({ error: 'Invalid request.' });
  },
);
