# Decisions — TASK_2026_2391_a792

| # | Decision | Evidence / source |
|---|---|---|
| 1 | Type REFACTORING, depth Partial | ptah_route_decide pre-flight: REFACTORING (model, conf 0.5113, fallbackCause none); depth null (low-confidence, modelProposal o2 0.23) -> skill table: known requirements, one lib. overallConfidence 0.5113. |
| 2 | Lanes enabled, approval mode lane-review | No stored preference (memory search empty); codex has confirmed room. |
| 3 | Design spec with ASCII wireframes stands in for an HTML prototype | Restyle of existing components with existing primitives; wireframes cover each section. Cross-side reviewer can REVISE if insufficient. |
| 4 | Compact token numbers with exact value in title/sr | User asked for bold, readable number stats; exact value stays accessible. |
| 6 | "Before" screenshots = the user's two Electron screenshots (dark theme) | CLAUDE.md: visual review in Electron only; ptah_browser is not Electron. |
| 5 | No capability removals | Parity inventory in design-spec.md keeps every row. |
| 7 | Gate 1.7 passed (lane-review) | design-review.md REVISE (codex) -> Revision 1 R1–R9 -> design-review-2.md APPROVED (codex, cross-side). Author: orchestrator (claude). |
| 8 | Two parallel file-disjoint implement batches with claude frontend-developer subagents; code review by codex (different family) | Batch A detail/*, Batch B findings/* + runs list. |
| 9 | CI check failure question answered separately; hardening guard in status coordinator proposed, not started | GitHub status history of 8b1dfa1 + DB rows; fix already on main via 054830bde6b (#1625). |
| 10 | Code review fix round: all 5 codex findings fixed (1 Serious, 3 Moderate, 1 Minor); re-review APPROVED | code-review.md -> code-review-2.md. Implementers: claude (frontend-developer subagents); reviewer: codex. |
| 11 | Stepper connector rail removed instead of approximated | CSS cannot tell which step ends a wrapped grid row (codex finding 5). |
| 12 | Electron visual review not run locally | CLAUDE.md forbids serve/dev targets unless the user asks; reported in the PR test plan. |
