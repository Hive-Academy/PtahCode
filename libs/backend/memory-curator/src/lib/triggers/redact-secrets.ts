/**
 * `redactSecrets` moved to `@ptah-extension/shared`
 * (`libs/shared/src/lib/providers/redact-secrets.ts`) in TASK_2026_2577_b7a3.
 *
 * The knowledge ingestion pipeline must redact source text before it stores or
 * embeds it, and a second matcher would drift from this one — the weaker copy
 * being the one that runs on the user's private corpus. Importing it from
 * `memory-curator` instead pulled that library's whole barrel, and with it
 * tsyringe and the SQLite stack, into a pure text path.
 *
 * This file stays as a re-export so the existing callers and
 * `redact-secrets.spec.ts` keep their import path.
 */
export { REDACTED, redactSecrets } from '@ptah-extension/shared';
