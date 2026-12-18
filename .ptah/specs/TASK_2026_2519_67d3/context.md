# TASK_2026_2519_67d3 — First-call context size telemetry (local) and safe cuts

Program: TASK_2026_2484_b68b. Evidence: TASK_2026_2516_6255/research-report.md (merged in #1913).

## User decisions (2026-12-17)

- Target: tomorrow's release. Full auto until merged. Merge with `--admin` after green CI,
  an approving cross-side review and a passed dev A/B test; then clean worktree and branches.
- The work must help every workspace that Ptah opens, not only the PtahCode repository.
  So no CLAUDE.md trim in this task.
- Telemetry privacy (user question): no data leaves the machine.
  - Record numbers only: section character lengths, eager/deferred tool counts, schema bytes,
    first API call token counters (input, cache write, cache read). No prompt text, file
    content, path, tool argument or model output.
  - Store only in the local state database (`~/.ptah/state/sessions.sqlite`), like
    `session_usage_turns`. No upload, no Sentry event or breadcrumb, no log line with the
    numbers at info level or above that Sentry could forward. Add a test that proves this.
- A/B test on the dev instance before merge: base (before #1885) vs `main` vs this branch,
  Claude Haiku, one run per prompt, PtahCode plus one Hive-Academy repository.

## Scope

1. Telemetry (required): first-call size record, local only.
2. Safe cuts (each kept only if the A/B test shows no degradation):
   - STE opt-out for internal-only child sessions (style owners: chat-session.service.ts,
     resume path; keep explicit user style choices and adopted user-facing tabs).
   - Condense ptah-ui hint (ptah-ui-hint.ts) and the formatting/AskUserQuestion parts of
     ptah-core-prompt.ts:89–118 where they repeat.
   - Shorten repeated tool lookup/reporting text in session-child-contract.ts:39–57.
   - Limit the memory snapshot to fewer subjects/corpora (memory-prompt-injector.ts:85–86).
3. Out of scope (measure first, per research-report.md): core substitution table,
   handshake, eager-tool deferral, skill/agent descriptions, guidance budget, full prompt.

## Gate 0.1

- Lanes enabled (user: "with our gemini, codex and other cli agents"); approval mode `lane-review`.
- Plan and implementation: Codex. Plan review and code review: Antigravity Gemini (cross-side).
