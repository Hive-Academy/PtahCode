/**
 * Q11: last local check on the exact bytes to be written. The schema already
 * keeps free text out, so any finding means a defect and stops the export.
 * Reports rule names only, never the text that matched.
 */
import { redactSecrets } from '../../libs/backend/memory-curator/src/lib/triggers/redact-secrets';

export interface LocalIdentity {
  readonly username: string;
  readonly homedir: string;
}

/** Digests that the exporter writes itself; the secret rules flag long hex. */
const OWN_DIGESTS =
  /"(?:row_hash|group_id|task_group_id|sha256|source_sha256|exporter_commit)":"(?:[0-9a-f]{64}|[0-9a-f]{40})"/g;

const PERSONAL: ReadonlyArray<readonly [string, RegExp]> = [
  ['email', /[^\s"@]+@[^\s"@]+\.[A-Za-z]{2,}/],
  ['home path', /(?:\/home\/|\/Users\/|[\\/]Users[\\/])/i],
  ['IP address', /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/],
  ['phone number', /\+\d{9,15}\b/],
];

export function scanForPrivateData(text: string, identity: LocalIdentity): string[] {
  const clean = text.replace(OWN_DIGESTS, '"digest":""');
  const found = PERSONAL.filter(([, pattern]) => pattern.test(clean)).map(([name]) => name);
  if (redactSecrets(clean) !== clean) found.push('secret');
  const lower = clean.toLowerCase();
  if (identity.homedir.length > 1 && lower.includes(identity.homedir.toLowerCase()))
    found.push('home folder');
  const words = lower.split(/[^a-z0-9_-]+/).flatMap((word) => [word, ...word.split(/[_-]/)]);
  if (identity.username.length > 2 && words.includes(identity.username.toLowerCase()))
    found.push('user name');
  return found;
}
