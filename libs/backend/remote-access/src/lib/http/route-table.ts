import type { AllowedAuthorities, AllowedAuthority } from './origin-policy';
import { parseRequestTarget, type RequestTarget } from './request-target';
import type { ResolvedFile, StaticResolver } from './static-files';
export type RouteId = 'RT-01' | 'RT-02' | 'RT-03' | 'RT-04' | 'RT-05' | 'RT-06';
export type HttpMethod = 'GET' | 'HEAD' | 'POST';
export interface RouteRow {
  readonly id: RouteId;
  readonly methods: readonly HttpMethod[];
  readonly upgrade: boolean;
  readonly origin: 'required-exact' | 'if-present';
}
export const ROUTES = {
  renderer: {
    id: 'RT-01',
    methods: ['GET', 'HEAD'],
    upgrade: false,
    origin: 'if-present',
  },
  pairPage: {
    id: 'RT-02',
    methods: ['GET', 'HEAD'],
    upgrade: false,
    origin: 'if-present',
  },
  pairApi: {
    id: 'RT-03',
    methods: ['POST'],
    upgrade: false,
    origin: 'required-exact',
  },
  sessionApi: {
    id: 'RT-04',
    methods: ['GET'],
    upgrade: false,
    origin: 'if-present',
  },
  ws: {
    id: 'RT-05',
    methods: ['GET'],
    upgrade: true,
    origin: 'required-exact',
  },
  uploadApi: {
    id: 'RT-06',
    methods: ['POST'],
    upgrade: false,
    origin: 'required-exact',
  },
} as const satisfies Record<string, RouteRow>;

export type RouteTarget =
  | { kind: 'renderer-html' }
  | { kind: 'renderer-file'; file: ResolvedFile }
  | { kind: 'host-asset'; file: ResolvedFile }
  | { kind: 'pair-asset'; file: ResolvedFile }
  | { kind: 'api'; name: 'pair' | 'session' | 'ws' | 'upload' };

export type Classification =
  | {
      outcome: 'refuse';
      status: 403 | 404 | 405;
      rule: 'host' | 'path' | 'method' | 'origin';
    }
  | {
      outcome: 'route';
      row: RouteRow;
      target: RouteTarget;
      authority: AllowedAuthority;
    };

function lookup(
  { rawPath, segments }: RequestTarget,
  files: StaticResolver,
): { row: RouteRow; target: RouteTarget } | null {
  switch (rawPath) {
    case '/':
    case '/index.html':
      return { row: ROUTES.renderer, target: { kind: 'renderer-html' } };
    case '/api/pair':
      return { row: ROUTES.pairApi, target: { kind: 'api', name: 'pair' } };
    case '/api/session':
      return {
        row: ROUTES.sessionApi,
        target: { kind: 'api', name: 'session' },
      };
    case '/api/upload':
      return {
        row: ROUTES.uploadApi,
        target: { kind: 'api', name: 'upload' },
      };
    case '/ws':
      return { row: ROUTES.ws, target: { kind: 'api', name: 'ws' } };
    case '/pair':
    case '/pair/pair.js':
    case '/pair/pair.css': {
      const file = files.resolve('assets', [
        rawPath === '/pair' ? 'pair.html' : segments[1],
      ]);
      return file
        ? { row: ROUTES.pairPage, target: { kind: 'pair-asset', file } }
        : null;
    }
    case '/__ptah/bridge.js':
    case '/__ptah/overlay.css': {
      const file = files.resolve('assets', [segments[1]]);
      return file
        ? { row: ROUTES.renderer, target: { kind: 'host-asset', file } }
        : null;
    }
    default: {
      if (['pair', '__ptah', 'api'].includes(segments[0])) return null;
      const file = files.resolve('renderer', segments);
      return file
        ? { row: ROUTES.renderer, target: { kind: 'renderer-file', file } }
        : null;
    }
  }
}
/**
 * True if any header marks the request as proxied or tailnet-identified (Tailscale
 * Serve): any `X-Forwarded-*` header (prefix match, so unlisted names such as
 * `X-Forwarded-Port` count), `Forwarded`, or any `Tailscale-User-*` header. Header
 * names are compared case-insensitively. Used only to REFUSE the loopback authority
 * class (P2-Q1, user decision 2026-12-14); it never grants or selects an authority.
 */
function isProxied(headers: Record<string, unknown> | undefined): boolean {
  if (!headers) return false;
  return Object.keys(headers).some((name) => {
    const lower = name.toLowerCase();
    return (
      lower === 'forwarded' ||
      lower.startsWith('x-forwarded-') ||
      lower.startsWith('tailscale-user-')
    );
  });
}
export function classifyRequest(
  input: {
    method: string;
    rawUrl: string;
    host: string | undefined;
    origin: string | undefined;
    isUpgrade: boolean;
    headers?: Record<string, unknown>;
  },
  allowed: AllowedAuthorities,
  files: StaticResolver,
): Classification {
  const authority = allowed.matchHost(input.host);
  if (!authority) return { outcome: 'refuse', status: 403, rule: 'host' };
  if (authority.class === 'loopback' && isProxied(input.headers))
    return { outcome: 'refuse', status: 403, rule: 'host' };
  const parsed = parseRequestTarget(input.rawUrl);
  const route = parsed && lookup(parsed, files);
  if (!route) return { outcome: 'refuse', status: 404, rule: 'path' };
  const { row } = route;
  if (
    input.isUpgrade !== row.upgrade ||
    !row.methods.some((m) => m === input.method)
  )
    return { outcome: 'refuse', status: 405, rule: 'method' };
  if (
    (row.origin === 'required-exact' || input.origin !== undefined) &&
    !allowed.matchOrigin(input.origin, authority)
  )
    return { outcome: 'refuse', status: 403, rule: 'origin' };
  return { outcome: 'route', ...route, authority };
}
