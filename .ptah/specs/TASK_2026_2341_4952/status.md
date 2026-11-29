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

PR #1538, head `36aad915a`: all 18 CI checks pass (CI workflow — lint, typecheck, build,
validate-deps, di-lint, test shards 1-4; Electron E2E — all 4 shards + aggregate; docs-build;
git-real-git on ubuntu, macos, windows; GitGuardian). One genuine flake along the way: `test
(shard 3/4)` failed once on an unrelated `mcp-bench` timing test
(`host-launcher.spec.ts`, guard-mode real-path-handle check racing a 300 ms sample window
against a SQLite WAL write) — nothing in this diff touches `mcp-bench`. Reran only that job
(`gh run rerun --job`); it passed clean on retry, confirming it was flaky, not a regression.

Caution for future phases sharing this machine: after confirming green, this session pushed two
more docs-only status commits before telling a peer the PR was ready, which retriggered the full
~20-minute CI pipeline twice more for no code change. A peer review caught this. Batch every
status/doc edit into the same commit as the code change, before the first push, instead of
updating `context.md`/`status.md` again afterward.

`reviewDecision` is still `REVIEW_REQUIRED`, 0 human/bot reviews posted. CodeRabbit hit its free
OSS review-limit on the first push and stayed rate limited even after its stated "8 minutes"
and after an explicit `@coderabbitai review` retrigger comment — almost certainly a shared
org-wide quota being consumed by the sibling P1-P4 phase PRs opened the same day, not something
controllable from this session. This is reported, not silently dropped: review is pending
external capacity or a human reviewer, not a defect in this PR.

Two duplicate task folders (`TASK_2026_2340_64e0`, `TASK_2026_2340_7786`), created by this
session's own `ptah_task_create` timeouts, were found in the diff by a peer review and removed
in a follow-up commit. Canonical task ID for phase P5 is `TASK_2026_2341_4952`.

`ptah_agent_report` to the parent was retried twice after CI settled and failed both times with
`unattributed-caller`, so this file remains the authoritative record. No open findings or
blockers from this session's side. CI gate is satisfied; review is the only remaining PR state.
