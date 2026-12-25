import type { IncomingHttpHeaders } from 'node:http';
import type { RemoteLog } from '../log';
import type { Clock } from '../ports';
import type { AllowedAuthorities } from './origin-policy';

/** Diagnostic only. No write access to the allowlist or the service. */
export class HostObservation {
  private nextLog = -Infinity;
  constructor(
    private readonly clock: Pick<Clock, 'now'>,
    private readonly log: RemoteLog,
  ) {}
  observe(
    headers: IncomingHttpHeaders,
    allowed: Pick<AllowedAuthorities, 'matchHost'>,
  ): void {
    const forwarded = headers['x-forwarded-host'];
    if (
      headers['x-forwarded-proto'] !== 'https' ||
      typeof forwarded !== 'string' ||
      this.clock.now() < this.nextLog
    )
      return;
    if (
      allowed.matchHost(headers.host)?.class !== 'loopback' ||
      allowed.matchHost(forwarded)?.scheme !== 'https'
    )
      return;
    this.nextLog = this.clock.now() + 60_000;
    this.log.event('host-observation', { result: 'rewritten' });
  }
}
