# Decisions

| # | Decision | Evidence | Source |
| --- | --- | --- | --- |
| 1 | Type BUGFIX, depth Partial, plus the UI-redesign insert (inventory → design → prototype → document-review → Gate 1.7). | pre-flight: taskType null (skill-table, low-confidence, modelProposal o2 0.30); depth Partial (model 0.66). Request says "error"/"broken" and asks to re-architect the surface. | route_decide + skill rules |
| 2 | Lanes enabled, approval mode `lane-review`. | No stored lane preference in memory; codex has confirmed room. | Gate 0.1 default |
| 3 | fix-impl on codex instead of the routed antigravity. | Router tie (50 vs 50, decided by tie-break). codex has confirmed room; antigravity limit state is unconfirmed. Implementer family codex lets an in-process Claude reviewer stay cross-family. | orchestrator |
| 4 | Inventory on antigravity (routed). | Routed row, read-only work, file-disjoint from fix-impl. | route_decide |
| 6 | Fix the review's Moderate finding (cold npx cache race) now: preview the first skill alone, then fan out to 4. Orchestrator made the 1-file edit and rewrote the two concurrency tests (the old ones passed only via their 2 s watchdog after the change); codex re-reviews (cross-family). | code-logic-review.md Moderate #1; onboarding is the first-run path, so the cache is often cold. | orchestrator |
| 7 | Commit scope `rpc-handlers,setup-wizard`; `onboarding` is not in the scope enum. | `npx commitlint` rejected `onboarding`. | evidence |
| 8 | Onboarding `tsconfig.spec.json` errors that the lane reported are not a gate: the project `typecheck` target passed. | .ptah/tmp/fix-lint-tc.log LINTTC_EXIT=0 | evidence |
| 9 | Inventory accepted: 41 capabilities, no remove-proposed. Spot-checked `ptah-table` (ui/patterns/table/table.component.ts:28) and lanes-table row expansion (lanes-table.component.html:1-8). | parity-inventory.md | orchestrator |
| 10 | Details open as inline expandable rows (lanes-table pattern), not a new side panel. | Existing pattern with focus handling; a side panel adds a new surface. User asked for tables "similar to" existing ones. | evidence |
| 11 | Analyze unjudged fallback uses the same compact tables; Team Builder keeps its host contract (owner decision, recovery, install) through a shared table renderer with mode inputs. | Inventory "Shared consumers"; consistency. | evidence |
| 12 | Long candidate lists: one row per stack item; its candidates (chosen + rejected with reasons) live in the expandable detail row as a nested compact table; bounded scroll viewport with sticky column header for the main table. No paging. | Screenshot 3 (rejected list fills the screen); declarative dashboard bounded viewport (dashboard-table.component.ts:64). Paging hides selections across pages. | evidence |
| 5 | Fix = bounded-concurrency staging in preview (4 at a time, keep input order) + explicit long renderer timeouts for preview and install calls. Install stays sequential on the backend (it has cancel support and writes into the workspace). | Log timings; `stageConsentSkill` uses per-call mkdtemp dirs, so parallel staging is safe. | evidence |
