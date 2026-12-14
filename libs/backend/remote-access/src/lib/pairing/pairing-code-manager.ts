import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  encodePairingCode,
  normalizePairingCode,
  formatPairingCode,
} from '@ptah-extension/worker-protocol';
import { PAIRING, type OriginKind } from '../remote-access.constants';
import type { Clock } from '../ports';
import { sameAuthority, type CanonicalAuthority } from '../http/origin-policy';
export type CodeScope =
  { kind: 'loopback' } | { kind: 'tailnet'; authority: CanonicalAuthority };
export interface ActiveCode {
  expiresAt: number;
  generation: number;
  scope: CodeScope;
}
export type PairingCancelReason =
  'disable' | 'restart' | 'trust-loss' | 'user' | 'replaced';
type Attempt =
  | { ok: true; generation: number; scope: CodeScope }
  | { ok: false; paused: boolean };
function digest(salt: Buffer, code: string) {
  return createHash('sha256').update(salt).update(code).digest();
}
export class PairingCodeManager {
  private version = 0;
  private current: ActiveCode | null = null;
  private salt: Buffer = randomBytes(32);
  private hash = randomBytes(32);
  private attempts = 0;
  private failures: number[] = [];
  private pausedUntil = 0;
  constructor(
    private readonly clock: Pick<Clock, 'now'>,
    private readonly bytes: (n: number) => Buffer = randomBytes,
  ) {}
  get generation() {
    return this.version;
  }
  get paused() {
    return this.clock.now() < this.pausedUntil;
  }
  get active(): ActiveCode | null {
    return this.current && this.current.expiresAt > this.clock.now()
      ? structuredClone(this.current)
      : null;
  }
  create(ttlSec: number | undefined, scope: CodeScope) {
    if (this.paused) throw Error('Pairing paused');
    const ttl = ttlSec ?? PAIRING.codeTtlDefaultSec;
    if (
      !Number.isInteger(ttl) ||
      ttl < PAIRING.codeTtlMinSec ||
      ttl > PAIRING.codeTtlMaxSec
    )
      throw RangeError('Invalid pairing lifetime');
    const code = encodePairingCode(this.bytes(5));
    this.salt = this.bytes(32);
    this.hash = digest(this.salt, code);
    this.attempts = 0;
    const expiresAt = this.clock.now() + ttl * 1000;
    this.current = {
      expiresAt,
      generation: ++this.version,
      scope: structuredClone(scope),
    };
    return { code: formatPairingCode(code), expiresAt };
  }
  cancel(_reason: PairingCancelReason): void {
    this.version++;
    this.current = null;
  }
  attempt(
    input: string,
    ctx: { authorityClass: OriginKind; authority: CanonicalAuthority },
  ): Attempt {
    const matches = timingSafeEqual(
      digest(this.salt, normalizePairingCode(input) ?? ''),
      this.hash,
    );
    if (this.paused) return { ok: false, paused: true };
    const active = this.active;
    // A loopback request is already authenticated by the Host-header authority
    // check before attempt() runs (same machine, same bound port), so it is
    // accepted against any active code, loopback- or tailnet-scoped. A tailnet
    // request still needs the code's own tailnet scope with a matching authority.
    if (
      matches &&
      active &&
      (ctx.authorityClass === 'loopback' ||
        (active.scope.kind === 'tailnet' &&
          sameAuthority(active.scope.authority, ctx.authority)))
    ) {
      this.current = null;
      return { ok: true, generation: active.generation, scope: active.scope };
    }
    if (active && ++this.attempts >= PAIRING.attemptsPerCode)
      this.current = null;
    const now = this.clock.now();
    this.failures = this.failures.filter(
      (at) => now - at < PAIRING.globalFailureWindowMs,
    );
    this.failures.push(now);
    if (this.failures.length >= PAIRING.globalFailureLimit)
      this.pausedUntil = now + PAIRING.pauseMs;
    return { ok: false, paused: this.paused };
  }
  resume(): void {
    this.failures = [];
    this.pausedUntil = 0;
  }
}
