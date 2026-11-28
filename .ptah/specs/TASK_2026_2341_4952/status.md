# Status report — TASK_2026_2341_4952 (Phase P5)

`ptah_agent_report` to the parent session failed with reason `unattributed-caller`, so this is
the fallback record the task brief asked for.

## Summary

Phase P5 (branch `fix/antigravity-grok-official-usage`) is implemented, verified, committed,
and the PR is open: https://github.com/Hive-Academy/PtahCode/pull/1538

- **Antigravity**: removed the `v1internal` OAuth quota reader, the local language-server
  `GetUserStatus` scraper (CSRF theft, spoofed `ideName`, `rejectUnauthorized: false`, HTTP
  fallback), the OS-keyring sign-in probe, and the `google_accounts.json` owner lookup. Stopped
  writing `trustedWorkspaces` (now relies solely on the existing `--add-dir` flag). Kept and
  hardened the official `agy -p /usage --output-format json` subprocess as the sole quota
  source: zero-turn guard preserved, now prewarmed before session open, with its existing
  cache/backoff.
- **Grok**: removed the billing-proxy reader (`cli-chat-proxy.grok.com/v1/billing`,
  `~/.grok/auth.json`, hardcoded OIDC client key) and the `auth.json` read in
  `GrokCliAdapter.ensureTokensFresh`. Probed the official Grok CLI (v1.0.92): `grok usage` /
  `grok usage --json` both require the interactive `/usage` flow and exit 1 non-interactively,
  no JSON schema available — landed as `no-usage-source` (documented-gap pattern), same as other
  providers with no official API. Session-history usage and the live ACP/429 ledger are
  untouched for both providers.

## Verification

- Focused jest: `auth-providers` (174 passed: `plan-usage.service.spec.ts`,
  `provider-owner.resolver.spec.ts`, `antigravity-cli-usage.source.spec.ts`), `cli-agent-runtime`
  (antigravity/grok adapter specs, `lane-limit-lookup.service.spec.ts`), `ptah-electron`
  (`provider-session-composition.spec.ts`) — all green.
- `npx tsc --noEmit` clean for `auth-providers`, `cli-agent-runtime`, and `ptah-electron`
  (`tsconfig.app.json`).
- `npx eslint` on every changed file: 0 errors, 19 pre-existing warnings (none newly introduced).
- Rebased onto `origin/main` (84b70c1ec) before push, no conflicts. Pre-push hook (di-lint +
  Electron `validate-deps`) passed.
- Three test failures found in the lane's initial diff were fixed by the coordinator before
  commit (all in `auth-providers`, all expectation-only, no production-code change needed):
  - `plan-usage.service.spec.ts` — a generic credits-merge test used `'grok'` as a stand-in
    provider id and relied on the now-removed `READER_SOURCE_LABELS.grok` default; fixed by
    having its mock reader set `source: 'provider-api'` explicitly.
  - `plan-usage.service.spec.ts` — a stale-reading-provenance test still expected the old
    `antigravity` source label `'local-rpc'`; updated to the new `'cli-command'` label.
  - `provider-owner.resolver.spec.ts` — a cross-test leak (an earlier test's unawaited opencode
    credential-cache read landing inside the next, synchronous test) made
    `ownerForAntigravity()`'s "reads no account metadata" assertion flaky; fixed by clearing the
    `readFile` mock immediately before the call under test.
- Two apparent `cli-agent-runtime`/`ptah-electron` nx test failures during the shared machine-wide
  verify run were JS heap OOM crashes from system-wide memory pressure (multiple concurrent
  sessions' verify runs), not real regressions — both suites passed cleanly once re-run in
  isolation with free memory available.

## Housekeeping

Two duplicate task folders (`TASK_2026_2340_64e0`, `TASK_2026_2340_7786`) were created by
transient timeouts of this session's own `ptah_task_create` call early on. The system already
marked them `cancelled` with `duplicates: [TASK_2026_2341_4952]`; no action was needed beyond
committing them as-is.

## Open decisions

None outstanding. Grok landing as `no-usage-source` was the pre-authorized fallback outcome from
this task's own brief, confirmed with the implementing lane mid-run.

## Final result

PR #1538 is complete: all CI checks pass (CI workflow — lint, typecheck, build, validate-deps,
di-lint, test shards 1-4; Electron E2E — all 4 shards; docs-build; git-real-git on ubuntu,
macos, windows; GitGuardian). `ptah_agent_report` to the parent was retried after CI settled and
again failed with `unattributed-caller`, so this file remains the authoritative record. Two
duplicate task folders (`TASK_2026_2340_64e0`, `TASK_2026_2340_7786`) found in the diff by a peer
review were removed in a follow-up commit; canonical task ID for phase P5 is
`TASK_2026_2341_4952`. No open findings or blockers. Task is ready for review and merge.
