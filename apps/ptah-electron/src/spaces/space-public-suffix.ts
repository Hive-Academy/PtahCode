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

export function isPublicSuffixHost(hostname: string): boolean {
  const result = parse(hostname, {
    allowPrivateDomains: true,
    extractHostname: false,
  });
  return result.domain === null || result.publicSuffix === hostname;
}
