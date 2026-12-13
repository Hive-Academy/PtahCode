import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { PAIRING } from '../remote-access.constants';
import type { PairingCodeManager } from '../pairing/pairing-code-manager';
import { AdmissionClosedError, type DeviceStore } from '../store/device-store';
import type { AdmissionControl } from '../service/admission-control';
import type { Clock } from '../ports';
import {
  originKind,
  sameAuthority,
  type AllowedAuthority,
  type AllowedAuthorities,
} from './origin-policy';
import { securityHeaders } from './security-headers';

export interface PairingDeps {
  manager: PairingCodeManager;
  store: Pick<DeviceStore, 'epoch' | 'createDevice' | 'revokeDevice' | 'path'>;
  admission: AdmissionControl;
  allowed: AllowedAuthorities;
  clock: Pick<Clock, 'now'>;
  listenerInstanceId: string;
  isAccepting: (id: string) => boolean;
  onPairingChanged?: () => void;
  onExchangeRejected?: () => void;
  onPaired: (label: string) => void;
  onSaveFailed: (path: string) => void;
}
const schema = z.strictObject({
  code: z.string().max(32),
  label: z.string().max(PAIRING.labelMaxChars).optional(),
});
function browserLabel(agent = '') {
  // Derive a short label without retaining the full User-Agent string.
  if (/Edg\//.test(agent)) return 'Edge';
  if (/Firefox\//.test(agent)) return 'Firefox';
  if (/Chrome\//.test(agent)) return 'Chrome';
  if (/Safari\//.test(agent)) return 'Safari';
  return 'Browser';
}
async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > PAIRING.bodyMaxBytes) return 'oversized';
    chunks.push(chunk);
  }
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    return schema.safeParse(JSON.parse(raw)).data;
  } catch {
    // degradation-audit: reported - an undecodable body is undefined, so the empty code fails the attempt.
    return undefined;
  }
}

export async function pairingEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  matched: AllowedAuthority,
  deps: PairingDeps,
): Promise<void> {
  const { manager, admission, store, listenerInstanceId, clock } = deps;
  function reply(status: number, reason: string) {
    if (!req.complete) res.shouldKeepAlive = false;
    res.writeHead(status, securityHeaders('api'));
    res.end(JSON.stringify({ reason }));
  }
  if (
    req.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  )
    return reply(415, 'unsupported-media-type');
  if (Number(req.headers['content-length']) > PAIRING.bodyMaxBytes)
    return reply(413, 'too-large');
  const until = clock.now() + PAIRING.revocationSettleMaxMs;
  const settle = () => admission.settled(Math.max(0, until - clock.now()));
  const unavailable = () =>
    admission.denyAll || !deps.isAccepting(listenerInstanceId);
  while (admission.pending)
    if ((await settle()) !== 'saved') return reply(503, 'store-failed');
  if (unavailable()) return reply(503, 'store-failed');
  const body = await readBody(req);
  if (body === 'oversized') return reply(413, 'too-large');
  // No await between admission, authority recheck, consumption and epoch capture.
  while (admission.pending)
    if ((await settle()) !== 'saved') return reply(503, 'store-failed');
  if (unavailable()) return reply(503, 'store-failed');
  const current = deps.allowed.matchHost(req.headers.host);
  if (
    !current ||
    current.class !== matched.class ||
    !sameAuthority(current.authority, matched.authority)
  )
    return reply(403, 'forbidden');
  if (manager.paused) return reply(429, 'paused');
  const kind = originKind(matched.class);
  const attempt = manager.attempt(body?.code ?? '', {
    authorityClass: kind,
    authority: matched.authority,
  });
  if (!attempt.ok) {
    deps.onPairingChanged?.();
    return attempt.paused ? reply(429, 'paused') : reply(400, 'rejected');
  }
  const generation = admission.generation;
  const epochAtCompare = store.epoch;
  const rejectExchange = () => {
    if (manager.generation === attempt.generation) deps.onExchangeRejected?.();
    return reply(400, 'rejected');
  };
  let created;
  try {
    created = await store.createDevice({
      label: body?.label?.trim() || browserLabel(req.headers['user-agent']),
      originKind: kind,
      listenerInstanceId: kind === 'loopback' ? listenerInstanceId : null,
      epochAtCompare,
    });
  } catch (error) {
    // degradation-audit: reported - the exchange gets HTTP 503 and onSaveFailed reports the store path.
    if (error instanceof AdmissionClosedError) return rejectExchange();
    reply(503, 'store-failed');
    deps.onSaveFailed(store.path);
    return;
  }
  const { token, record } = created;
  if (
    !admission.isCurrent(generation) ||
    unavailable() ||
    manager.generation !== attempt.generation ||
    store.epoch !== epochAtCompare ||
    res.destroyed
  ) {
    void store
      .revokeDevice(record.deviceId)
      .catch(() => deps.onSaveFailed(store.path));
    return rejectExchange();
  }
  res.writeHead(200, securityHeaders('api'));
  res.end(
    JSON.stringify({
      token,
      deviceId: record.deviceId,
      expiresAt: record.absoluteExpiresAt,
    }),
  );
  deps.onPaired(record.label);
}
