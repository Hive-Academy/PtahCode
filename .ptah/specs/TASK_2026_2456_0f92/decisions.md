# Decisions — TASK_2026_2456_0f92

| # | Decision | Evidence | Reversible |
|---|----------|----------|------------|
| 1 | Approval mode `lane-review`. Gate 1.7 passed after 3 review rounds (Codex, Codex, in-process Claude). Implementation starts without a separate user approval of the look; the coordinator can pause it. | design-spec-review*.md; coordinator message | yes |
| 2 | Batch 0 of the spec (projection `providerId` fallback) moves OUT of this PR into the follow-up PR that wires the host child outcome, because PR #1776 changes the same function in `command-center-projection.source.ts` and both would conflict. | PR #1776 diff | yes |
| 3 | Implementation by Codex lanes in file-disjoint batches: A (layout, labels), B (node look, sprite cache, status), C (renderer, scene component), D (state icon, overlay, page wiring), E (contrast spec). | design-spec.md section 11 | yes |
| 4 | The right-sidebar progress bars stay out of scope. Header "idle" mismatch is routed to cc-orchestrator-only. | Parent brief; coordinator | yes |
