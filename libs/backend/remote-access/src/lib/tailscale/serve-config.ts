import {
  parseHostHeader,
  type CanonicalAuthority,
} from '../http/origin-policy';
import type { OwnershipRecordV1 } from '../store/remote-access-settings-store';
import { ownershipLocalPort } from './tailscale-cli';

export interface CanonicalTarget extends CanonicalAuthority {
  scheme: string | null;
  path: string;
}
export interface ServeEntry {
  source: 'config' | `foreground:${string}` | `service:${string}`;
  port: number;
  hostPort: string | null;
  kind:
    | 'tcp-https'
    | 'tcp-http'
    | 'tcp-forward'
    | 'tcp-terminate-tls'
    | 'web-proxy'
    | 'web-text'
    | 'web-redirect'
    | 'web-other'
    | 'unknown';
  path: string | null;
  target: CanonicalTarget | null;
  funnel: boolean;
}
export type ServeStatus = ServeEntry[] | 'unknown';
export type FunnelFinding =
  | { kind: 'funnel'; funnelPort: number; target: 'ptah-port' | 'local-target' }
  | { kind: 'none' }
  | { kind: 'unknown' };
export type ExposureVerdict =
  | { kind: 'free' }
  | { kind: 'owned' }
  | { kind: 'manual'; port: number }
  | { kind: 'conflict'; port: number }
  | { kind: 'unknown' };
export interface ExposureInput {
  entries: ServeStatus;
  dnsName: string | null;
  tailnetPort: number;
  localPort: number;
  manual: CanonicalAuthority | null;
  record: OwnershipRecordV1 | null;
  listenerInstanceId?: string | null;
}
export interface ExposureReport {
  listenerInstanceId: string | null;
  localPort: number;
  tailnetPort: number;
  funnel: FunnelFinding;
  configured: ExposureVerdict;
  manual: ExposureVerdict | null;
  provenConflicts: { authority: 'configured' | 'manual'; port: number }[];
  unverifiable: ('status' | 'dns' | 'funnel' | 'configured' | 'manual')[];
  discovered: { port: number } | null;
  decision: 'blocked' | 'conflict' | 'unknown' | 'verified';
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function parsePort(key: string): number | null {
  return /^[1-9]\d{0,4}$/.test(key) && Number(key) <= 65535
    ? Number(key)
    : null;
}
function hostPort(key: string) {
  const parsed = parseHostHeader(key);
  if (parsed?.port && key.toLowerCase() === parsed.host + ':' + parsed.port)
    return parsed.port;
  // Foreign services can use a short SNI name. They still occupy the port,
  // even though such a name cannot be a Ptah authority.
  const shortName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?:(\d+)$/i.exec(key);
  return shortName ? parsePort(shortName[1]) : null;
}

// Preserve the literal path. URL resolution would turn /admin/.. into an owned root.
function parseTarget(value: string): CanonicalTarget | null {
  const match =
    /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\[::1\]|[a-z0-9.-]+):(\d+)([/?#].*)?$/i.exec(
      value,
    );
  if (!match) return null;
  const port = parsePort(match[3]);
  if (!port) return null;
  return {
    scheme: match[1]?.toLowerCase() ?? null,
    host: match[2].toLowerCase(),
    port,
    path: match[4] ?? '',
  };
}
function hasExtraFields(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).some((key) => !allowed.includes(key));
}

/** Keep positive evidence even if a sibling entry is unreadable. A port-zero
 * sentinel denotes an unscoped parse failure and prevents a successful check. */
class ServeParser {
  private readonly entries: ServeEntry[] = [];
  private readonly allowed = new Map<string, number>();
  private incomplete = false;
  private pairs(value: unknown): [string, unknown][] {
    if (value === undefined) return [];
    if (!object(value)) {
      this.incomplete = true;
      return [];
    }
    return Object.entries(value);
  }
  private tcp(source: ServeEntry['source'], key: string, value: unknown) {
    const port = parsePort(key);
    if (!port || !object(value)) {
      this.incomplete = true;
      return;
    }
    const base = { port, source, path: null, hostPort: null, funnel: false };
    const before = this.entries.length;
    if (hasExtraFields(value, ['HTTPS', 'HTTP', 'TCPForward', 'TerminateTLS']))
      this.incomplete = true;
    for (const key of ['HTTPS', 'HTTP'] as const) {
      if (value[key] === true)
        this.entries.push({
          ...base,
          kind: key === 'HTTPS' ? 'tcp-https' : 'tcp-http',
          target: null,
        });
      else if (value[key] !== undefined && value[key] !== false)
        this.incomplete = true;
    }
    for (const key of ['TCPForward', 'TerminateTLS'] as const) {
      const raw = value[key];
      if (raw === undefined || raw === '') continue;
      if (typeof raw !== 'string') {
        this.incomplete = true;
        continue;
      }
      this.entries.push({
        ...base,
        kind: key === 'TCPForward' ? 'tcp-forward' : 'tcp-terminate-tls',
        target: key === 'TCPForward' ? parseTarget(raw) : null,
      });
    }
    if (this.entries.length === before) this.incomplete = true;
  }
  private web(source: ServeEntry['source'], key: string, value: unknown) {
    const port = hostPort(key);
    if (!port || !object(value)) {
      this.incomplete = true;
      return;
    }
    const handlers = this.pairs(value['Handlers']);
    if (!handlers.length || hasExtraFields(value, ['Handlers']))
      this.incomplete = true;
    for (const [path, handler] of handlers) {
      if (!object(handler) || !path.startsWith('/')) {
        this.incomplete = true;
        continue;
      }
      const base = { source, port, hostPort: key, path, funnel: false };
      const before = this.entries.length;
      if (hasExtraFields(handler, ['Proxy', 'Text', 'Path', 'Redirect']))
        this.incomplete = true;
      for (const field of ['Proxy', 'Text', 'Path', 'Redirect'] as const) {
        const raw = handler[field];
        if (raw === undefined || raw === '') continue;
        if (typeof raw !== 'string') {
          this.incomplete = true;
          continue;
        }
        const kinds = {
          Proxy: 'web-proxy',
          Path: 'web-other',
          Text: 'web-text',
          Redirect: 'web-redirect',
        } as const;
        this.entries.push({
          ...base,
          kind: kinds[field],
          target: field === 'Proxy' ? parseTarget(raw) : null,
        });
      }
      if (before === this.entries.length) this.incomplete = true;
    }
  }
  parse(json: unknown): ServeStatus {
    const pending: { source: ServeEntry['source']; value: unknown }[] = [
      { source: 'config', value: json },
    ];
    while (pending.length) {
      const item = pending.pop();
      if (!item || !object(item.value)) {
        this.incomplete = true;
        continue;
      }
      const { source, value } = item;
      if (
        hasExtraFields(value, [
          'TCP',
          'Web',
          'AllowFunnel',
          'Foreground',
          'Services',
        ])
      )
        this.incomplete = true;
      this.handlers(source, value);
      for (const [key, child] of this.pairs(value['Foreground']))
        pending.push({ source: `foreground:${key}`, value: child });
      for (const [key, child] of this.pairs(value['Services']))
        pending.push({ source: `service:${key}`, value: child });
    }
    return this.finish();
  }
  private handlers(
    source: ServeEntry['source'],
    value: Record<string, unknown>,
  ) {
    const start = this.entries.length;
    for (const [key, data] of this.pairs(value['TCP']))
      this.tcp(source, key, data);
    for (const [key, data] of this.pairs(value['Web']))
      this.web(source, key, data);
    const ports = new Set<number>();
    const web = new Set<number>();
    for (const entry of this.entries.slice(start)) {
      if (entry.kind === 'tcp-https' || entry.kind === 'tcp-http')
        ports.add(entry.port);
      if (entry.hostPort) web.add(entry.port);
    }
    if (
      [...ports].some((p) => !web.has(p)) ||
      [...web].some((p) => !ports.has(p))
    )
      this.incomplete = true;
    for (const [key, enabled] of this.pairs(value['AllowFunnel'])) {
      const port = hostPort(key);
      if (!port || typeof enabled !== 'boolean') this.incomplete = true;
      else if (enabled) this.allowed.set(key.toLowerCase(), port);
    }
  }
  private finish(): ServeStatus {
    const funnelPorts = new Set(this.allowed.values());
    const seen = new Set<number>();
    for (const entry of this.entries) {
      entry.funnel = entry.hostPort
        ? this.allowed.has(entry.hostPort.toLowerCase())
        : funnelPorts.has(entry.port);
      if (entry.funnel && (entry.hostPort || entry.kind === 'tcp-forward'))
        seen.add(entry.port);
    }
    for (const port of funnelPorts)
      if (!seen.has(port)) this.unknown(port, true);
    if (this.incomplete) {
      if (!this.entries.length) return 'unknown';
      this.unknown(0, false);
    }
    return this.entries;
  }
  private unknown(port: number, funnel: boolean) {
    this.entries.push({
      kind: 'unknown',
      source: 'config',
      port,
      hostPort: null,
      path: null,
      target: null,
      funnel,
    });
  }
}

export function parseServeStatus(json: unknown): ServeStatus {
  return new ServeParser().parse(json);
}
export function incompleteStatus(entries: ServeStatus): boolean {
  return (
    entries === 'unknown' ||
    entries.some((e) => e.kind === 'unknown' || (isForward(e) && !e.target))
  );
}
function isForward(e: ServeEntry) {
  return e.kind === 'web-proxy' || e.kind === 'tcp-forward';
}
function forwards(e: ServeEntry, localPort: number) {
  return (
    isForward(e) &&
    e.target?.port === localPort &&
    ['localhost', '127.0.0.1', '[::1]'].includes(e.target.host)
  );
}
function listenerTarget(e: ServeEntry, localPort: number) {
  const t = e.target;
  return (
    t &&
    forwards(e, localPort) &&
    t.host !== '[::1]' &&
    (t.path === '' || t.path === '/') &&
    t.scheme === (e.kind === 'web-proxy' ? 'http' : null)
  );
}
function findFunnel({
  entries,
  tailnetPort,
  manual,
  localPort,
}: ExposureInput): FunnelFinding {
  if (entries === 'unknown') return { kind: 'unknown' };
  const enabled = entries.filter((e) => e.funnel);
  const same = enabled.find(
    (e) => e.port === tailnetPort || e.port === manual?.port,
  );
  if (same)
    return { kind: 'funnel', funnelPort: same.port, target: 'ptah-port' };
  const local = enabled.find((e) => forwards(e, localPort));
  if (local)
    return { kind: 'funnel', funnelPort: local.port, target: 'local-target' };
  if (
    entries.some((e) => e.kind === 'unknown') ||
    enabled.some((e) => isForward(e) && !e.target)
  )
    return { kind: 'unknown' };
  return { kind: 'none' };
}

function matches(
  record: OwnershipRecordV1 | null,
  host: string,
  port: number,
  localPort: number,
  target: CanonicalTarget | null,
) {
  if (!record || record.dnsName !== host || record.tailnetPort !== port)
    return false;
  try {
    // verdict already requires HTTP on the listener port and a root path.
    return (
      ownershipLocalPort(record) === localPort &&
      target !== null &&
      target.host === parseTarget(record.target)?.host
    );
  } catch {
    // degradation-audit: reported - an unparseable target is not proven owned, and the verdict says so.
    return false;
  }
}
function verdict(
  { entries, localPort, record }: ExposureInput,
  host: string | null,
  port: number,
): ExposureVerdict {
  if (entries === 'unknown') return { kind: 'unknown' };
  const onPort = entries.filter((e) => e.port === port && e.kind !== 'unknown');
  const proxies = onPort.filter((e) => e.kind === 'web-proxy');
  const https = onPort.filter((e) => e.kind === 'tcp-https');
  const foreign = onPort.some((e) => {
    if (e.kind === 'tcp-https') return false;
    if (e.kind !== 'web-proxy' || e.path !== '/') return true;
    if (host && e.hostPort !== host + ':' + port) return true;
    return e.target !== null && !listenerTarget(e, localPort);
  });
  if (foreign || proxies.length > 1 || https.length > 1)
    return { kind: 'conflict', port };
  if (!host || incompleteStatus(entries)) return { kind: 'unknown' };
  if (!onPort.length) return { kind: 'free' };
  if (!https.length || !proxies.length || https[0].source !== proxies[0].source)
    return { kind: 'unknown' };
  if (
    proxies[0].source === 'config' &&
    matches(record, host, port, localPort, proxies[0].target)
  )
    return { kind: 'owned' };
  return { kind: 'manual', port };
}

export function evaluateExposure(input: ExposureInput): ExposureReport {
  const {
    entries,
    dnsName,
    tailnetPort,
    localPort,
    manual,
    listenerInstanceId = null,
  } = input;
  const funnel = findFunnel(input);
  const configured = verdict(input, dnsName, tailnetPort);
  const checked = manual ? verdict(input, manual.host, manual.port) : null;
  const provenConflicts: ExposureReport['provenConflicts'] = [];
  const unverifiable: ExposureReport['unverifiable'] = [];
  if (incompleteStatus(entries)) unverifiable.push('status');
  if (!dnsName) unverifiable.push('dns');
  if (funnel.kind === 'unknown') unverifiable.push('funnel');
  if (configured.kind === 'conflict')
    provenConflicts.push({ authority: 'configured', port: tailnetPort });
  if (configured.kind === 'unknown') unverifiable.push('configured');
  if (manual && (checked?.kind === 'conflict' || checked?.kind === 'free'))
    provenConflicts.push({ authority: 'manual', port: manual.port });
  if (checked?.kind === 'unknown') unverifiable.push('manual');
  const discovery =
    entries === 'unknown'
      ? undefined
      : entries.find(
          (e) =>
            !e.funnel &&
            listenerTarget(e, localPort) &&
            (e.port !== tailnetPort || configured.kind === 'manual'),
        );
  const decision =
    funnel.kind === 'funnel'
      ? 'blocked'
      : provenConflicts.length
        ? 'conflict'
        : unverifiable.length
          ? 'unknown'
          : 'verified';
  return {
    listenerInstanceId,
    localPort,
    tailnetPort,
    funnel,
    configured,
    manual: checked,
    provenConflicts,
    unverifiable,
    decision,
    discovered: discovery ? { port: discovery.port } : null,
  };
}
