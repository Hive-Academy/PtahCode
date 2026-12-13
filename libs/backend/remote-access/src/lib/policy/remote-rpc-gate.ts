import {
  RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PREFIX,
  type RpcMethodName,
} from '@ptah-extension/shared';
import {
  REMOTE_FIRE_AND_FORGET_TYPES,
  type RemoteFireAndForgetType,
} from '../ports';
import { SAFE_ID_PATTERN } from '../remote-access.constants';
const known: ReadonlySet<string> = new Set(RPC_METHOD_NAMES);
export const REMOTE_HOST_ONLY_METHODS: ReadonlySet<RpcMethodName> =
  new Set<RpcMethodName>([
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
  ]);
export type GateVerdict =
  | { allow: true; method: RpcMethodName }
  | { allow: false; reason: 'unknown-method' }
  | {
      allow: false;
      errorCode: 'HOST_ONLY' | 'REMOTE_FORBIDDEN';
      error: string;
      method: RpcMethodName;
    };
export function isSafeRemoteId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}
export function isRemoteFireAndForget(
  type: string,
): type is RemoteFireAndForgetType {
  return REMOTE_FIRE_AND_FORGET_TYPES.some((t) => t === type);
}
function isKnown(method: string): method is RpcMethodName {
  return known.has(method);
}
export function checkRemoteRpc(method: string, params: unknown): GateVerdict {
  if (!isKnown(method)) return { allow: false, reason: 'unknown-method' };
  const forbidden = {
    allow: false,
    method,
    errorCode: 'REMOTE_FORBIDDEN',
    error: 'This action is unavailable remotely.',
  } as const;
  if (method.startsWith(REMOTE_ACCESS_RPC_PREFIX)) return forbidden;
  if (REMOTE_HOST_ONLY_METHODS.has(method))
    return {
      allow: false,
      method,
      errorCode: 'HOST_ONLY',
      error: 'This action works only on the desktop.',
    };
  const obj =
    params !== null && typeof params === 'object' && !Array.isArray(params)
      ? params
      : null;
  if (
    method === 'settings:set' &&
    obj &&
    'key' in obj &&
    obj.key === 'agentOrchestration.codexAutoApprove'
  )
    return forbidden;
  if (
    method === 'agent:setConfig' &&
    obj &&
    Object.prototype.hasOwnProperty.call(obj, 'codexAutoApprove')
  )
    return forbidden;
  if (
    method === 'agent:permissionResponse' &&
    (!obj || !('requestId' in obj) || !isSafeRemoteId(obj.requestId))
  )
    return { ...forbidden, error: 'Invalid request.' };
  return { allow: true, method };
}
