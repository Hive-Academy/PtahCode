# Decisions

## Gate 0.1 — CLI lanes
- No stored lane preference found (`ptah_memory_search` returned no hits).
- `ptah_agent_list`: `codex` installed, confirmed room (Weekly 72%, resets in ~4.5 days).
- Default with no preference and a spawnable capable lane: lanes **enabled**.
- Approval mode: **lane-review** is not applicable — this BUGFIX has no `plan`/`architecture`/
  `design` document gate (plan-free flow). The implementation gets an independent code-logic
  review before the first push instead (rule 5, final PR review).
- Task is BUGFIX with a fully evidence-backed fix already specified by the finding report
  (exact wording, exact error-code approach, exact files). No scope ambiguity → no Gate 0/1.5
  escalation needed.

## Design (evidence-based, logged in `context.md`)
- Additive `kind` discriminant on `AuthRequiredError` instead of a new error subclass: every
  existing `instanceof AuthRequiredError` call site is unaffected by an added optional field,
  whereas a subclass needs re-auditing every one of those sites.
- Reuse the existing TASK_2026_865 carry-over wiring and banner outputs (`reauth`, `carryOver`,
  `dismiss`) unchanged; only wording and the recovery branch in `onAuthReauth()` change. This
  keeps the fix presentational/text-and-code-routing, matching "keep ids, RPC values and storage
  unchanged apart from the new code."

## Review
- Independent code-logic review on the full diff before the first push (final PR review, rule 5):
  implementer is the `codex` lane (family `codex`); reviewer picked from a different family
  (`code-logic-reviewer` subagent, Claude family) — no same-family fallback needed.
- Findings and disposition (one fix round, per the "Never" rules and rule 4):
  - **Serious — fixed.** `libs/backend/worker-runtime/src/lib/in-process-rpc.ts` `ERROR_MAP` had
    no `PROVIDER_MISMATCH` entry, so a worker `chat:continue` hitting a mismatch fell through to
    `'INTERNAL'` instead of the actionable `NO_PROVIDER_READY`. Added the entry plus a test.
  - **Moderate — fixed.** `provider-carry-over-launch.ts` `mapFailure`'s `HISTORY_UNREADABLE`/
    `START_FAILED` paths re-flagged the banner without the owning banner's `errorCode`, so a
    failed carry-over retry on a mismatched session reverted to the exact "Authentication
    required" wording F7 reports. Added `PendingCarryOver.bannerErrorCode`, threaded it through
    both construction sites and `mapFailure`, plus regression tests and a fixed spec that now
    expects the explicit 4th argument.
  - **Moderate — fixed (one-file, local).** `follow-up-queue.service.ts` `FAILURE_REASON` had no
    `PROVIDER_MISMATCH` entry, so a rejected queued follow-up showed a generic reason instead of
    "the session's provider changed". Added the entry plus a test.
  - **Minor — fixed alongside the Moderate carry-over fix.** The compact `START_FAILED`
    no-owning-banner branch matched only `'AUTH_REQUIRED'`; widened to also match
    `'PROVIDER_MISMATCH'`, plus a regression test.
  - **Moderate — reopened and fixed after the automated `PtahCode Review` PR gate (status
    `PtahCode Review: failure`, "Review found Critical or Major issues") flagged this exact gap
    as its major finding** ("Gateway recovery guidance" in the posted walkthrough comment):
    `gateway-chat-bridge.ts`'s `runTurn` catch block forwards only `error.message` for
    `AuthRequiredError`. Every other throw site bakes its recovery instruction into `message`
    itself (confirmed by reading `workspace-provider-profile-resolver.ts` lines 546-562 and
    `provider-session-execution.ts`); only `rejectStoredProviderMismatch`'s new message is purely
    factual, with the instruction only in `recoveryHint`, so the gateway bridge now shows a
    mismatch notice with no recovery instruction. Fixed narrowly: the gateway bridge appends
    `error.recoveryHint` to the reply text only when `error.kind === 'provider-mismatch'`,
    leaving every other kind's already-self-contained `message` untouched and leaving the banner's
    `.message` (and its exact task-specified wording) unchanged. Added a regression test in
    `gateway-chat-bridge.spec.ts`. Verified via `npm run verify -- --related -p
    @ptah-extension/gateway-chat-bridge` and `-t lint,typecheck -p @ptah-extension/gateway-chat-bridge`.

## Second automated-review pass (commit `584d4bc4`, after the gateway fix above)
- The `PtahCode Review` status re-ran on the new head and confirmed the prior major finding gone
  (incremental scope note: "Both prior open failures persist on unchanged paths" refers to the
  two pre-existing dismissed/held items from the first pass, not a regression). It surfaced one
  new inline finding:
  - **Minor — fixed (corrected an earlier, wrong locality call).** "Gateway recovery offers a
    fresh session on a main-chat-only provider" (`gateway-chat-bridge.ts:526`):
    `rejectStoredProviderMismatch`'s `recoveryHint` always said "...or start a new session on
    ${activeName}", but when the active provider is a provider-session id
    (`PROVIDER_SESSION_PROVIDER_IDS`, e.g. `antigravity-cli`, `gemini-api`), that provider can
    only run in Ptah's main chat (`provider-session-execution.ts`'s `consumer !== 'chat'` guard),
    so a gateway user could not act on that half of the hint. The automated reviewer's own follow-up
    comment on this entry correctly pointed out the "not local" reasoning below was wrong: the
    `resolveExecutionProfile` call site that reaches `rejectStoredProviderMismatch` for a gateway
    turn (`workspace-provider-profile-resolver.ts:425`, via `GatewayTurnPreparation.prepareTurn`'s
    `consumer: 'gateway'`) already has `input.consumer` in scope, so no public contract change was
    needed. Fixed by adding an optional `consumer` parameter to the private
    `rejectStoredProviderMismatch` and passing it through at that one call site; when
    `consumer === 'gateway'` and the active provider is `isProviderSessionProviderId(...)`, the
    hint drops the "start a new session" clause. The other call site
    (`resolveProviderProfileForWorkspace`, a public method with no gateway callers) is untouched,
    so its hint text and the main chat banner's wording are unaffected. Added a regression test.
    ~~Not fixed in this round...~~ (superseded; kept here struck through so the "not local" mistake
    is visible rather than silently erased).
- `git-real-git (macos-latest)` CI check was cancelled (not failed) after 18m46s on this head,
  while its ubuntu/windows matrix siblings passed in ~5 min each; `gh run rerun` refused both the
  single job and the whole run ("workflow file may be broken" / "cannot be rerun"), a known `gh`
  limitation with dynamically generated Nx-affected workflows. Treated as an infra flake unrelated
  to this change, not a real regression; reported as-is rather than forced through.

## Final state (commit `6346faa1`)
- Fixed the Minor finding above with an actual code change (not just recorded), corrected the
  decisions.md wording the reviewer flagged as a factual error, and re-ran the full focused
  check set for both touched projects: all green.
- All real GitHub Actions CI checks pass on `6346faa1`: lint, typecheck, every test shard,
  `git-real-git` on all three OSes, `electron-e2e`, `webview-e2e`, `docs-build`, `checks`,
  `main`, `GitGuardian Security Checks`, `CodeRabbit`. The unrelated `mcp-bench` flake
  (`host-launcher.spec.ts`'s guard-mode timing test) seen on an earlier head did not recur.
- `PtahCode Review` shows `failure` on `6346faa1` with description "Review failed before
  completion" — a tool-side error (no review body or findings were posted for this head), not a
  code finding. Unlike the prior two rounds (each with a specific, fixable finding), there is
  nothing here to act on; it reads as the review service itself erroring out on this run.
  Reported as a failing check, not silently treated as a pass, per CLAUDE.md.
