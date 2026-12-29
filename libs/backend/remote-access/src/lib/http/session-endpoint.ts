import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DeviceStore } from '../store/device-store';
import { originKind, type AllowedAuthority } from './origin-policy';
import { securityHeaders } from './security-headers';

export function sessionEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  store: Pick<DeviceStore, 'verify'>,
  matched: AllowedAuthority,
  listenerInstanceId: string,
): void {
  const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const verdict = token
    ? store.verify(token, {
        authorityClass: originKind(matched.class),
        listenerInstanceId,
        markExpired: false,
      })
    : ({ ok: false, reason: 'invalid' } as const);
  res.writeHead(verdict.ok ? 200 : 401, securityHeaders('api'));
  res.end(
    JSON.stringify(
      verdict.ok
        ? { status: 'valid', expiresAt: verdict.record.absoluteExpiresAt }
        : { reason: verdict.reason },
    ),
  );
}
