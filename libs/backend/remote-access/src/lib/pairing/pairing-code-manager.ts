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
/**
 * `mismatch: 'scope'` means the submitted code matched the active code but was
 * presented at an authority the code is not scoped to; every other refusal,
 * including a paused manager and an absent or expired code, is `'code'`.
 */
type Attempt =
  | { ok: true; generation: number; scope: CodeScope }
  | { ok: false; paused: boolean; mismatch: 'code' | 'scope' };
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
    if (this.paused) return { ok: false, paused: true, mismatch: 'code' };
    const active = this.active;
    const scoped =
      active !== null &&
      active.scope.kind === ctx.authorityClass &&
      (active.scope.kind === 'loopback' ||
        sameAuthority(active.scope.authority, ctx.authority));
    if (matches && active) {
      if (scoped) {
        this.current = null;
        return { ok: true, generation: active.generation, scope: active.scope };
      }
      // The scope still has to refuse - a tailnet peer reaches the loopback
      // listener with the Host header preserved - but it costs nothing. Getting
      // here means the caller already holds the correct code, so there is
      // nothing left to guess: the per-code budget and the global pause would
      // only destroy a live code and lock out its real address, which is what a
      // user retrying at the wrong URL used to do to themselves.
      return { ok: false, paused: false, mismatch: 'scope' };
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
    return { ok: false, paused: this.paused, mismatch: 'code' };
  }
  resume(): void {
    this.failures = [];
    this.pausedUntil = 0;
  }
}
