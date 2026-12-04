# Status — TASK_2026_2383_9d2e (handoff snapshot 2026-12-02)

## Done
- main fast-forwarded (already up to date, 81cc24f29d0). Worktree `.claude-worktrees/review-panel-insights`,
  branch `feat/review-panel-insights`; node_modules symlink -> main checkout verified.
- Task folder created; context.md, decisions.md (O1–O6) written.
- Plan phase: task-description.md (req 1–7, data matrix, reusable components appendix) and
  parity-inventory.md (48 capabilities, no removals). Plan subagent handoff record dismissed (finished).

## In flight (at snapshot time)
- Design DONE. Gate 1.7 PASSED by user approval (O15); codex review lane stopped.
- Architecture DONE. Gate 2 PASSED: kimi round 1 APPROVED (O19).
- Gate 1 PASSED: kimi round 1 APPROVED (8/10). Architect to settle multi-model wording in Req 3.3.

## Key findings
- Renderer-only: run failure + code, fallbacks (incl. at-limit skips), per-lane duration/status/lane/model/usage, attempt timing, head retry.
- Contract gaps (optional fields, mapped in libs/backend/review-core/src/lib/persistence/review-query.repository.ts):
  G1 GitHub status-sync row (review_status_sync) not mapped into ReviewRun;
  G2 model each lane actually ran dropped during usage aggregation;
  G3 stop cause + reset time only in raw lens StageRecord.error; masked to "Review stage failed" for triage/verification.
- Out of scope: persisted Antigravity pool state (only in unmerged PR #1614); lane_outcome_records join (no attempt key).

## Remaining (in order)
1. (done) Gate 1 passed.
2. (done) Gate 1.7 passed (user).
3. (done) Gate 2 passed.
4. Implementation: see batches.md. A1, B1 lanes done (read, accepted pending inner loop). Running: A2 resume codex c43680a3 (tests), B2 codex 078213b6. Then B3, B4. BLOCKER O21: better-sqlite3 segfaults under Node locally -> SQLite-backed specs CI-only unless user asks for a rebuild.
5. Kimi code-logic review of combined diff; one fix round.
6. Inner-loop verify: `npm run verify -- --related -p <projects>`, `-t lint,typecheck`, and `-t typecheck-templates -p ptah-extension-webview`; logs to .ptah/tmp/*.log.
7. Electron visual review: empty / running / failed / partial, dark + light, before/after.
8. Commit by explicit paths (scopes review-runs-ui, webview, review-core, review-contracts, electron); push in background; PR with Summary/Test plan/screenshots; set task.md in_review; watch CI + reviews. Do not merge.
