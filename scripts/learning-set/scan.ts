/**
 * Q11: last local check on the exact bytes to be written or printed. The schema
 * already keeps free text out, so any finding means a defect and stops the run.
 * Reports rule names only, never the text that matched.
 */
// Imported from its real home, not through the `memory-curator` re-export:
// this module runs in a `ts-node --transpile-only` CHILD process (see the
// spec's `spawnSync`), which applies no tsconfig `paths`, so the re-export's
// `@ptah-extension/shared` specifier would not resolve there. This file has no
// imports of its own, so the chain terminates here.
import { redactSecrets } from '../../libs/shared/src/lib/providers/redact-secrets';

export interface LocalIdentity {
  readonly username: string;
  readonly homedir: string;
}

/** Digests that the exporter writes itself; the secret rules flag long hex. */
const OWN_DIGESTS =
  /"(?:row_hash|group_id|task_group_id|sha256|source_sha256|group_key_id|exporter_commit)":"(?:[0-9a-f]{64}|[0-9a-f]{40})"/g;

const PERSONAL: ReadonlyArray<readonly [string, RegExp]> = [
  ['email', /[^\s"@]+@[^\s"@]+\.[A-Za-z]{2,}/],
  ['home path', /(?:\/home\/|\/Users\/|[\\/]Users[\\/])/i],
  ['IP address', /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/],
  ['phone number', /\+\d{9,15}\b/],
];

/**
 * Every string value except the fixed chat roles, so that an account named
 * `user` does not block each export. Object keys are fixed by the exporter.
 */
function valuesOf(node: unknown, key = ''): string[] {
  if (typeof node === 'string') return key === 'role' ? [] : [node];
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([name, child]) => valuesOf(child, name));
}

/** `text` is one JSON value on each line. */
export function scanForPrivateData(text: string, identity: LocalIdentity): string[] {
  const clean = text.replace(OWN_DIGESTS, '"digest":""');
  const found = PERSONAL.filter(([, pattern]) => pattern.test(clean)).map(([name]) => name);
  if (redactSecrets(clean) !== clean) found.push('secret');
  const values = clean
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line) => valuesOf(JSON.parse(line)))
    .map((value) => value.toLowerCase());
  const home = identity.homedir.toLowerCase();
  if (home.length > 1 && values.some((value) => value.includes(home))) found.push('home folder');
  // One letter would match fixed names such as `lane-a`.
  const user = identity.username.toLowerCase();
  const escaped = user.replace(/[^a-z0-9]/g, '\\$&');
  const standsAlone = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`);
  if (user.length > 1 && values.some((value) => standsAlone.test(value)))
    found.push('user name');
  return found;
}
