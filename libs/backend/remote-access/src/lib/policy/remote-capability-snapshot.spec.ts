import {
  REMOTE_METHOD_POLICIES,
  REMOTE_PERMISSION_CEILING,
} from './remote-capability-registry';
import { buildRemoteCapabilitySnapshot } from './remote-capability-snapshot';

describe('remote capability snapshot', () => {
  it('lists each unavailable method exactly once and omits reachable methods', () => {
    const { unavailable } = buildRemoteCapabilitySnapshot();
    const byMethod = new Map<string, (typeof unavailable)[number]>(
      unavailable.map((entry) => [entry.method, entry]),
    );
    expect(byMethod.size).toBe(unavailable.length);
    for (const [method, row] of Object.entries(REMOTE_METHOD_POLICIES)) {
      const entry = byMethod.get(method);
      if (row.policy === 'shared' || ('via' in row && row.via === 'redacted')) {
        expect(entry).toBeUndefined();
      } else if (row.policy === 'remote-fallback') {
        expect(entry).toStrictEqual({
          method,
          reason: 'browser-fallback',
          fallback: row.fallback,
        });
      } else {
        expect(entry).toStrictEqual({ method, reason: row.policy });
      }
      byMethod.delete(method);
    }
    expect(byMethod.size).toBe(0);
  });

  it('reuses one deeply frozen snapshot with the remote permission limits', () => {
    const snapshot = buildRemoteCapabilitySnapshot();
    expect(buildRemoteCapabilitySnapshot()).toBe(snapshot);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.unavailable)).toBe(true);
    expect(snapshot.unavailable.every(Object.isFrozen)).toBe(true);
    expect(snapshot.v).toBe(1);
    expect(snapshot.permissionCeiling).toBe(REMOTE_PERMISSION_CEILING);
    expect(snapshot.alwaysAllow).toBe(false);
  });
});
