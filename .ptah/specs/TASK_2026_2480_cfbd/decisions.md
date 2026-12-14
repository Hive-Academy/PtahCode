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
