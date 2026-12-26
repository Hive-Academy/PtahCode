import { session } from 'electron';

/** The proxy that the system settings give for `url`, or "DIRECT". */
export function resolveSystemProxy(url: string): Promise<string> {
  return session.defaultSession.resolveProxy(url);
}
