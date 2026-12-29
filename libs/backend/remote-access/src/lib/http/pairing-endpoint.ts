import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  PAIRING,
  PAIR_WRONG_ADDRESS_REASON,
} from '../remote-access.constants';
import type { PairingCodeManager } from '../pairing/pairing-code-manager';
import {
  AdmissionClosedError,
  DeviceLimitError,
  type DeviceStore,
} from '../store/device-store';
import type { AdmissionControl } from '../service/admission-control';
import type { Clock } from '../ports';
import {
  originKind,
  sameAuthority,
  type AllowedAuthority,
  type AllowedAuthorities,
} from './origin-policy';
import type { RefusalLog, RefusalStage } from './refusal-log';
import { securityHeaders } from './security-headers';

export interface PairingDeps {
  manager: PairingCodeManager;
  store: Pick<DeviceStore, 'epoch' | 'createDevice' | 'revokeDevice' | 'path'>;
  admission: AdmissionControl;
  allowed: AllowedAuthorities;
  clock: Pick<Clock, 'now'>;
  refusals: Pick<RefusalLog, 'record'>;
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
  function reply(status: number, reason: string, stage: RefusalStage) {
    // The stage goes ONLY to the host log: the status and the body below do not
    // depend on it, so an unauthenticated client learns nothing new from it. The
    // event carries the fixed stage string alone - no code material, token,
    // device id, authority, header value or label. At most one record per refused
    // request, and the log volume is bounded by RefusalLog's per-stage throttle,
    // NOT by the pairing attempt budget: 415, 413, the re-check 403, the early
    // 503s and an already-paused 429 all refuse before attempt() is ever called,
    // so PAIRING.attemptsPerCode and the global pause bound none of them.
    //
    // The diagnostic must never change the reply. It records AFTER the response
    // is committed, so a slow host sink cannot sit in front of the client's
    // bytes, and inside its own guard, so a throwing recorder cannot replace the
    // status with the 500 of HttpHost.handle or skip the onSaveFailed report
    // that follows a 503. `finally` keeps the record even when the response
    // write itself fails, which is how a destroyed response stays diagnosable.
    try {
      if (!req.complete) res.shouldKeepAlive = false;
      res.writeHead(status, securityHeaders('api'));
      res.end(JSON.stringify({ reason }));
    } finally {
      try {
        deps.refusals.record(stage);
      } catch {
        // degradation-audit: optional-capability - a diagnostic that cannot be
        // written is dropped; the client already has its refusal.
      }
    }
  }
  if (
    req.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  )
    return reply(415, 'unsupported-media-type', 'unsupported-media-type');
  if (Number(req.headers['content-length']) > PAIRING.bodyMaxBytes)
    return reply(413, 'too-large', 'too-large');
  const until = clock.now() + PAIRING.revocationSettleMaxMs;
  const settle = () => admission.settled(Math.max(0, until - clock.now()));
  const unavailable = () =>
    admission.denyAll || !deps.isAccepting(listenerInstanceId);
  while (admission.pending)
    if ((await settle()) !== 'saved')
      return reply(503, 'store-failed', 'store-failed');
  if (unavailable()) return reply(503, 'store-failed', 'store-failed');
  const body = await readBody(req);
  if (body === 'oversized') return reply(413, 'too-large', 'too-large');
  // No await between admission, authority recheck, consumption and epoch capture.
  while (admission.pending)
    if ((await settle()) !== 'saved')
      return reply(503, 'store-failed', 'store-failed');
  if (unavailable()) return reply(503, 'store-failed', 'store-failed');
  const current = deps.allowed.matchHost(req.headers.host);
  if (
    !current ||
    current.class !== matched.class ||
    !sameAuthority(current.authority, matched.authority)
  )
    return reply(403, 'forbidden', 'forbidden-host');
  if (manager.paused) return reply(429, 'paused', 'paused');
  const kind = originKind(matched.class);
  const attempt = manager.attempt(body?.code ?? '', {
    authorityClass: kind,
    authority: matched.authority,
  });
  if (!attempt.ok) {
    deps.onPairingChanged?.();
    if (attempt.paused) return reply(429, 'paused', 'paused');
    // A scope mismatch may tell the browser that the address is wrong: reaching
    // this branch requires the caller to already hold the correct live code, so
    // the reply discloses nothing the caller does not have. The status stays 400
    // and the host-log stage stays `scope`; a plain wrong code still says only
    // `rejected`, which is all an unauthenticated guesser may learn.
    const wrongAddress = attempt.mismatch === 'scope';
    return reply(
      400,
      wrongAddress ? PAIR_WRONG_ADDRESS_REASON : 'rejected',
      attempt.mismatch,
    );
  }
  const generation = admission.generation;
  const epochAtCompare = store.epoch;
  const rejectExchange = (stage: RefusalStage) => {
    if (manager.generation === attempt.generation) deps.onExchangeRejected?.();
    return reply(400, 'rejected', stage);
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
    if (error instanceof AdmissionClosedError)
      return rejectExchange('admission-closed');
    if (error instanceof DeviceLimitError)
      return rejectExchange('device-limit');
    reply(503, 'store-failed', 'store-failed');
    deps.onSaveFailed(store.path);
    return;
  }
  const { token, record } = created;
  // Same conditions and same order as one `||` chain: the first match wins and
  // nothing after it is evaluated, because these read live state.
  const supersededBy: ReadonlyArray<readonly [RefusalStage, () => boolean]> = [
    ['admission-generation', () => !admission.isCurrent(generation)],
    ['unavailable', unavailable],
    ['code-generation', () => manager.generation !== attempt.generation],
    ['epoch', () => store.epoch !== epochAtCompare],
    ['response-destroyed', () => res.destroyed],
  ];
  for (const [stage, superseded] of supersededBy)
    if (superseded()) {
      void store
        .revokeDevice(record.deviceId)
        .catch(() => deps.onSaveFailed(store.path));
      return rejectExchange(stage);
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
