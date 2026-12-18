import type { CacheClass } from './static-files';
export type ResponseClass =
  CacheClass | 'renderer-html' | 'pair-html' | 'api' | 'error';
export function securityHeaders(kind: ResponseClass): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
  switch (kind) {
    case 'renderer-html':
      headers['Content-Security-Policy'] =
        "frame-ancestors 'none'; object-src 'none'; base-uri 'self'";
      break;
    case 'pair-html':
      headers['Content-Security-Policy'] =
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
      break;
    case 'api':
    case 'error':
      headers['Content-Type'] = 'application/json';
      break;
    case 'immutable':
      headers['Cache-Control'] = 'private, max-age=31536000, immutable';
      break;
    case 'no-cache':
      headers['Cache-Control'] = 'no-cache';
      break;
  }
  return headers;
}
