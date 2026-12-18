import { securityHeaders } from './security-headers';
it('protects every response without cookies or CORS', () => {
  for (const kind of [
    'renderer-html',
    'pair-html',
    'api',
    'error',
    'immutable',
    'no-store',
    'no-cache',
  ] as const) {
    const headers = securityHeaders(kind);
    expect(headers).toMatchObject({
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control':
        kind === 'immutable'
          ? 'private, max-age=31536000, immutable'
          : kind === 'no-cache'
            ? kind
            : 'no-store',
    });
    expect(Object.keys(headers).join()).not.toMatch(
      /set-cookie|access-control-allow/i,
    );
    if (kind === 'api' || kind === 'error')
      expect(headers['Content-Type']).toBe('application/json');
  }
  expect(securityHeaders('renderer-html')['Content-Security-Policy']).toBe(
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  );
  expect(securityHeaders('pair-html')['Content-Security-Policy']).toContain(
    "default-src 'none'",
  );
});
