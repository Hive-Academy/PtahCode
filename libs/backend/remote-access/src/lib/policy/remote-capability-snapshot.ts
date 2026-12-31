import type {
  RemoteCapabilitySnapshot,
  RpcMethodName,
} from '@ptah-extension/shared';
import {
  REMOTE_METHOD_POLICIES,
  REMOTE_PERMISSION_CEILING,
} from './remote-capability-registry';

function createSnapshot(): RemoteCapabilitySnapshot {
  const unavailable: RemoteCapabilitySnapshot['unavailable'][number][] = [];
  for (const method of Object.keys(REMOTE_METHOD_POLICIES) as RpcMethodName[]) {
    const row = REMOTE_METHOD_POLICIES[method];
    if (row.policy === 'host-only' || row.policy === 'desktop-admin') {
      unavailable.push(Object.freeze({ method, reason: row.policy }));
    } else if (row.policy === 'remote-fallback' && row.via === 'browser') {
      unavailable.push(
        Object.freeze({
          method,
          reason: 'browser-fallback',
          fallback: row.fallback,
        }),
      );
    }
  }
  return Object.freeze({
    v: 2,
    unavailable: Object.freeze(unavailable),
    permissionCeiling: REMOTE_PERMISSION_CEILING,
    alwaysAllow: true,
  });
}

const SNAPSHOT = createSnapshot();

export function buildRemoteCapabilitySnapshot(): RemoteCapabilitySnapshot {
  return SNAPSHOT;
}
