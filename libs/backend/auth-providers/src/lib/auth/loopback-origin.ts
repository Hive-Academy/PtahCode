const LOOPBACK_BASE =
  /^(https?):\/\/(127\.0\.0\.1|\[::1\]|localhost)(:[1-9][0-9]{0,4})?$/;

/**
 * The origin of `base` (`scheme://host[:port]`, no path, no user info) when
 * it names a server on this computer by its literal loopback address, else
 * `undefined`. The literal spelling is compared because URL parsing also
 * accepts aliases, user info and traversal.
 *
 * With `mapLocalhost`, the hostname `localhost` (same scheme and port) maps to
 * `127.0.0.1`, so the caller still connects only to a loopback literal and a
 * hosts-file or DNS entry cannot redirect the request.
 */
export function loopbackOrigin(
  base: string,
  options: { readonly mapLocalhost?: boolean } = {},
): string | undefined {
  const match = LOOPBACK_BASE.exec(base);
  if (!match) return undefined;
  const [, scheme, host, port = ''] = match;
  if (host === 'localhost' && !options.mapLocalhost) return undefined;
  try {
    // A port above 65535 fails to parse; a default port is dropped by URL.
    return new URL(
      `${scheme}://${host === 'localhost' ? '127.0.0.1' : host}${port}`,
    ).origin;
  } catch {
    // degradation-audit: optional-capability — an address that does not parse is not a loopback origin; the caller makes no request.
    return undefined;
  }
}
