/**
 * Spaces (issue 2016): public suffix check for the Space CSP builder
 * (`implementation-plan.md` 3.2 rule 3, review finding S2).
 *
 * `buildSpaceCsp` refuses a wildcard directly above a public suffix
 * (`https://*.co.uk`, `https://*.github.io`). The check uses the public suffix
 * list, private section included, through `tldts`. It runs in the main
 * process, where the CSP is built, so the renderer bundle does not grow.
 */
import { parse } from 'tldts';

const PARSE_OPTIONS = {
  allowPrivateDomains: true,
  extractHostname: false,
} as const;

export function isPublicSuffixHost(hostname: string): boolean {
  const result = parse(hostname, PARSE_OPTIONS);
  if (result.domain === null || result.publicSuffix === hostname) return true;
  // A `*.hostname` rule on the list makes every direct child a public suffix.
  const child = `ptah-probe.${hostname}`;
  return parse(child, PARSE_OPTIONS).publicSuffix === child;
}
