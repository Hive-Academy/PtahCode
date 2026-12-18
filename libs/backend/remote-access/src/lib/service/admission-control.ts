import type { SignOutReason } from '@ptah-extension/shared';
import { REMOTE_CLOSE } from '../remote-access.constants';
import type { AllowedAuthorities } from '../http/origin-policy';
import type { PairingCancelReason } from '../pairing/pairing-code-manager';
export interface AdmissionDeps {
  closeAll(code: number, reason: 'revoked' | 'disabled'): void;
  cancelCode(reason: PairingCancelReason): void;
  allowlist: Pick<AllowedAuthorities, 'suspend' | 'restoreAfterManualSignOut'>;
  stopAccepting(): void;
  bumpEpoch(reason: SignOutReason): Promise<void>;
  fallback(reason: SignOutReason): Promise<void>;
}
type Result = 'saved' | 'failed';
export class AdmissionControl {
  private version = 0;
  private unsettled = 0;
  private denied = false;
  private manualOnly = true;
  private readonly waiters = new Set<(result: Result) => void>();
  constructor(private readonly deps: AdmissionDeps) {}
  get generation() {
    return this.version;
  }
  get pending() {
    return this.unsettled > 0;
  }
  get denyAll() {
    return this.denied;
  }
  canAdmit() {
    return !this.pending && !this.denied;
  }
  isCurrent(generation: number) {
    return this.canAdmit() && generation === this.version;
  }
  async revoke(reason: SignOutReason, o?: { disable?: true }): Promise<Result> {
    this.version++;
    this.unsettled++;
    this.manualOnly &&= reason === 'manual';
    try {
      this.deps.allowlist.suspend(reason !== 'manual');
      if (o?.disable) this.deps.stopAccepting();
      if (reason !== 'manual')
        this.deps.cancelCode(o?.disable ? 'disable' : 'trust-loss');
      if (o?.disable) this.deps.closeAll(REMOTE_CLOSE.DISABLED, 'disabled');
      else this.deps.closeAll(REMOTE_CLOSE.UNAUTHORIZED, 'revoked');
      await this.deps.bumpEpoch(reason);
      return 'saved';
    } catch {
      // degradation-audit: reported - the revocation returns failed and admission stays denied.
      this.denied = true;
      // The service reports failure of the separate settings fallback.
      // degradation-audit: reported - the service reports a failed settings fallback; this path returns failed.
      await this.deps.fallback(reason).catch(() => undefined);
      return 'failed';
    } finally {
      this.unsettled--;
      if (!this.pending) {
        if (this.manualOnly && !this.denied)
          this.deps.allowlist.restoreAfterManualSignOut();
        this.manualOnly = true;
        for (const done of this.waiters) done(this.denied ? 'failed' : 'saved');
        this.waiters.clear();
      }
    }
  }
  settled(maxMs: number): Promise<Result | 'timeout'> {
    if (!this.pending) return Promise.resolve(this.denied ? 'failed' : 'saved');
    return new Promise((resolve) => {
      const done = (result: Result) => {
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(done);
        resolve('timeout');
      }, maxMs);
      this.waiters.add(done);
    });
  }
}
