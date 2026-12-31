import type { RemoteReachableMethod } from '@ptah-extension/remote-access';
import type { LeakFixture } from './remote-response-secrets.fixtures';

/** These actions return only an ok flag and optional cause literals. */
export function permissionsLeakFixtures() {
  return {
    'remoteAccess:disable': {
      noHostSecret: {
        producers: [
          'libs/backend/remote-access/src/lib/remote-access-rpc.handlers.ts',
          'libs/backend/remote-access/src/lib/service/remote-access.service.ts',
        ],
        reason:
          'Returns an ok flag and a fixed failure cause; closes admission and device sockets.',
      },
    },
    'remoteAccess:signOutAllDevices': {
      noHostSecret: {
        producers: [
          'libs/backend/remote-access/src/lib/remote-access-rpc.handlers.ts',
          'libs/backend/remote-access/src/lib/service/remote-access.service.ts',
        ],
        reason:
          'Returns an ok flag and a fixed failure cause; never returns a device token.',
      },
    },
  } satisfies Partial<Record<RemoteReachableMethod, LeakFixture>>;
}
