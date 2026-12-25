import { RPC_METHOD_NAMES, type RpcMethodName } from '@ptah-extension/shared';
import {
  REMOTE_FIRE_AND_FORGET_TYPES,
  type RemoteFireAndForgetType,
} from '../ports';
import {
  remotePolicyOf,
  type RemoteRedaction,
} from './remote-capability-registry';

export { isSafeRemoteId } from './remote-param-rules';

export type GateVerdict =
  | {
      allow: true;
      method: RpcMethodName;
      params: unknown;
      redact?: RemoteRedaction;
    }
  | { allow: false; reason: 'unknown-method' }
  | {
      allow: false;
      errorCode: 'HOST_ONLY' | 'REMOTE_FORBIDDEN';
      error: string;
      method: RpcMethodName;
    };

export function isRemoteFireAndForget(
  type: string,
): type is RemoteFireAndForgetType {
  return REMOTE_FIRE_AND_FORGET_TYPES.some((t) => t === type);
}

const known: ReadonlySet<string> = new Set(RPC_METHOD_NAMES);

function isKnown(method: string): method is RpcMethodName {
  return known.has(method);
}

export function checkRemoteRpc(method: string, params: unknown): GateVerdict {
  if (!isKnown(method)) return { allow: false, reason: 'unknown-method' };

  const policy = remotePolicyOf(method);
  const forbidden = {
    allow: false,
    method,
    errorCode: 'REMOTE_FORBIDDEN',
    error: 'This action is unavailable remotely.',
  } as const;
  if (policy.policy === 'desktop-admin') return forbidden;
  if (
    policy.policy === 'host-only' ||
    (policy.policy === 'remote-fallback' && policy.via === 'browser')
  ) {
    return {
      allow: false,
      method,
      errorCode: 'HOST_ONLY',
      error: 'This action works only on the desktop.',
    };
  }

  if (policy.params) {
    try {
      const result = policy.params(params);
      if (!result.allow) return { ...forbidden, error: result.error };
      params = result.params;
    } catch {
      return forbidden;
    }
  }

  return policy.policy === 'remote-fallback'
    ? { allow: true, method, params, redact: policy.redact }
    : { allow: true, method, params };
}
