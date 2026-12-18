import type { Clock } from '../ports';
import {
  BIND_HOST,
  EXPOSURE,
  SERVE_HOST_HEADER,
  type OriginKind,
} from '../remote-access.constants';
export interface CanonicalAuthority {
  host: string;
  port: number;
}
export type AuthorityClass = 'loopback' | 'tailnet-managed' | 'tailnet-manual';
export interface AllowedAuthority {
  authority: CanonicalAuthority;
  scheme: 'http' | 'https';
  class: AuthorityClass;
}
export function originKind(value: AuthorityClass): OriginKind {
  return value === 'loopback' ? 'loopback' : 'tailnet';
}
export function sameAuthority(
  a: CanonicalAuthority,
  b: CanonicalAuthority,
): boolean {
  return a.host === b.host && a.port === b.port;
}

function isDnsName(host: string): boolean {
  const labels = host.split('.');
  return (
    host.length <= 253 &&
    labels.length >= 2 &&
    labels.every((label) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    ) &&
    !/^(?:[0-9]+|0x[0-9a-f]*)$/.test(labels[labels.length - 1])
  );
}
export function parseHostHeader(
  value: string | undefined,
): { host: string; port: number | null } | null {
  const match = value && /^([A-Za-z0-9.-]+)(?::([0-9]+))?$/.exec(value);
  if (!match) return null;
  const host = match[1].toLowerCase();
  if (host !== BIND_HOST && host !== 'localhost' && !isDnsName(host))
    return null;
  const port = match[2] === undefined ? null : Number(match[2]);
  return port !== null && (port < 1 || port > 65535) ? null : { host, port };
}
function defaultPort(scheme: AllowedAuthority['scheme']) {
  return scheme === 'https' ? 443 : 80;
}
export function parseOrigin(
  value: string | undefined,
): (CanonicalAuthority & { scheme: 'http' | 'https' }) | null {
  const match = value && /^(https?):\/\/(.+)$/i.exec(value);
  if (!match) return null;
  const parsed = parseHostHeader(match[2]);
  const scheme = match[1].toLowerCase() === 'http' ? 'http' : 'https';
  return parsed
    ? { scheme, host: parsed.host, port: parsed.port ?? defaultPort(scheme) }
    : null;
}
export type Refusal = { ok: false; reason: 'invalid-origin' };
export function parseManualOrigin(
  input: string,
): { canonical: string; authority: CanonicalAuthority } | Refusal {
  const parsed = parseOrigin(input);
  if (
    input !== input.toLowerCase() ||
    parsed?.scheme !== 'https' ||
    !isDnsName(parsed.host)
  )
    return { ok: false, reason: 'invalid-origin' };
  const { host, port } = parsed;
  return {
    canonical: 'https://' + host + (port === 443 ? '' : ':' + port),
    authority: { host, port },
  };
}
export class AllowedAuthorities {
  private managed: CanonicalAuthority | null = null;
  private manual: CanonicalAuthority | null = null;
  private lastPassedAt: number | null = null;
  private suspended = false;
  private suppressed = false;
  constructor(
    private readonly loopbackPort: number,
    private readonly clock: Pick<Clock, 'now'>,
  ) {}
  setManaged(a: CanonicalAuthority | null, lastPassedAt: number | null): void {
    this.managed = a && { ...a };
    this.lastPassedAt = lastPassedAt;
    if (a && lastPassedAt !== null) this.suspended = false;
  }
  setManual(a: CanonicalAuthority | null, exclusiveConfirmed: boolean): void {
    this.manual = a && exclusiveConfirmed ? { ...a } : null;
    if (this.manual) this.suspended = false;
  }
  suspend(withdraw = false): void {
    this.suspended = true;
    if (withdraw) {
      this.managed = null;
      this.manual = null;
      this.lastPassedAt = null;
    }
  }
  restoreAfterManualSignOut(): void {
    this.suspended = false;
  }
  setTailnetSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
  }
  matchHost(hostHeader: string | undefined): AllowedAuthority | null {
    const parsed = parseHostHeader(hostHeader);
    if (!parsed) return null;
    const { host, port } = parsed;
    if (host === BIND_HOST || host === 'localhost') {
      return (port ?? 80) === this.loopbackPort
        ? {
            authority: { host, port: this.loopbackPort },
            scheme: 'http',
            class: 'loopback',
          }
        : null;
    }
    if (this.suspended || this.suppressed || SERVE_HOST_HEADER === 'rewritten')
      return null;
    const authority = { host, port: port ?? 443 };
    if (
      this.managed &&
      sameAuthority(authority, this.managed) &&
      this.lastPassedAt !== null &&
      this.clock.now() - this.lastPassedAt <= EXPOSURE.freshnessMs
    )
      return { authority, scheme: 'https', class: 'tailnet-managed' };
    if (this.manual && sameAuthority(authority, this.manual))
      return { authority, scheme: 'https', class: 'tailnet-manual' };
    return null;
  }
  matchOrigin(
    origin: string | undefined,
    matchedHost: AllowedAuthority,
  ): boolean {
    const parsed = parseOrigin(origin);
    return (
      parsed !== null &&
      parsed.scheme === matchedHost.scheme &&
      sameAuthority(parsed, matchedHost.authority)
    );
  }
}
