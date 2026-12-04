# Batches — skills table redesign

Branch `feat/onboarding-skills-tables` (stacked on `fix/onboarding-skills-review`, PR #1618).
Gate 1.7: user approved the revision-1 design on 2026-12-02 ("the design is far better now",
no more design revision). The open items from design-spec-review-2.md (#2, #7, #8, #9) are
implementation requirements, listed per batch below.

All new files live in `libs/frontend/onboarding/src/lib/proposal/`. Store and RPCs do not
change, except the one store fix allowed in B3.

| Batch | Executor | Write set | Depends on | State |
| --- | --- | --- | --- | --- |
| B1 view models + leaf tables | codex lane | `stack-skill-table.adapters.ts` (+spec), `skill-candidate-table.component.ts` (+spec), `skill-review-summary.component.ts` (+spec) | — | pending |
| B2 stack + build tables | codex lane | `stack-skill-table.component.ts` (+spec), `stack-skill-row-detail.component.ts` (+spec), `skill-build-table.component.ts` (+spec) | B1 | pending |
| B3 host wiring + cleanup | codex lane | `stack-skill-review.component.{html,ts,css,spec.ts}`, `skill-selection-rail.component.{html,css}`, `skill-verdict-filter.component.ts`, `libs/frontend/ui/src/lib/patterns/table/table.component.ts` (inert `ptah-table-scrollport` class only), deletion of now-unused card/list components and their specs, optional minimal `stack-skill.store.ts` fix for the hidden count | B2 | pending |

## Review-2 items by batch
- B1: #2 full registry identity (`fullId`) and coverage evidence present in view models; candidate order chosen first then installs desc; checkbox description = persistent meta line at every width (#7).
- B2: #8 narrow rule — at <=640 px wrap the skill name beside its checkbox and move the verdict into the Stack item cell as a secondary line; #7 Escape inside the draft textarea does not open the discard dialog (editor-first), Escape elsewhere in detail returns focus to the expander; #2 render full ID + coverage evidence in detail for chosen, secondary and rejected candidates.
- B3: #2 hidden-candidate count under Build includes registry candidates on visible Build rows; Analyze fallback recommendations follow the stack-item filter (host `filteredRecommendations()`) with no-match + reset; #7 focus returns to the Stack item select after fallback "Show all"; #9 rail shows no "of 207" pool denominator in empty and load-error states; draft text survives rerender.
