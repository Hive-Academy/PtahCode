# Context

Parent task: TASK_2026_2554_fc6c (R2 memory investigation). Source brief:
`.ptah/specs/TASK_2026_2554_fc6c/r2-memory-brief.md` in the `fix-skills-learning-loop`
worktree (read-only reference).

## Scope (one PR, one commit per point, in this order)

1. **B** — data loss: 28,716 unprocessed `observation_queue` rows, 67% belong to 73 ended
   sessions with no memory at all. Add a bounded recovery pass keyed on
   `processed_at IS NULL`, on the existing boot-scan schedule/budget. No change to
   `maxConcurrentPerLane` or the 180s ceiling. Idempotent, restart-safe, must not starve
   live sessions, must terminate for rows that can never succeed. Estimate model-call/token
   cost of draining the existing backlog in the PR description; if costly, cap the
   automatic pass to new deferred work + a small per-start amount, leave the old backlog to
   an explicit user action.
2. **E** — correctness: extract prompt drops epistemic hedging. Add an epistemic-status rule
   to `EXTRACT_SYSTEM_PROMPT` + one eval case.
3. **D** — privacy: secrets/home paths outside the project reach `content`/`files_json`
   unredacted. Add one guard in `buildInsertRow`, reuse existing redaction/home-path rules,
   add a prompt sentence. Normal project paths stay usable.
4. **A** — provenance: `source_message_ids` always `'[]'`. Thread drained ids into the
   insert.
5. Diagnostic: coverage, backlog size, and per-skipped-session gating reason, where
   diagnostics already exist.

Out of scope (proposal only, no code): C1/C2/C3 (merge-identity fallback, supersede
history, worktree-scope normalization) — user-reserved decisions, written up as a short
proposal in the PR description.

## Rules

- Never touch real memory rows; no migration (ask first if one seems needed — conflicts
  with lane-run-scoring's pending migration).
- No real model calls in tests.
- Failing test first per point.
- Focused checks only (`npm run verify -- --related -p <projects>`, then
  `-t lint,typecheck -p <projects>`).
- Independent review before push. PR must go green on CI.
