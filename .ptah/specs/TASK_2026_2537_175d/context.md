# TASK_2026_2537_175d — Context

## Request

The user reviewed the V4 prototype of a compact chat stats sidebar. He likes the PLAN LIMITS
section of V4, specifically the segmented progress bars. Each bar has ten small segments.
Unconfirmed windows use a dashed outline.

The current Ptah stats sidebar shows plan limits as circular charts (dials). The user wants an
option, a toggle, so the stats sidebar can show the segmented bars instead of the dials.

## Visual reference

The visual reference came from the V4 prototype of TASK_2026_2492_b6ba. It is a standalone HTML
page, not an Angular component. Use it as a visual reference only.

- Prototype page: `/home/abdo/projects/PtahCode/.ptah/tmp/intern-replay-2026-12-19/a5/prototypes/v4.intern.html`
- Markup: `.../a5/prototypes/parts-v4/06-limits.html`
- CSS: `.../a5/prototypes/parts-v4/03-css-new.html` (lines 9–53)
- Design brief and data model: `.../a5/design-brief.md`, `.../a5/data-model.md`
- Sample data: `.../a5/prototypes/sample-data.v2.json`
- Original task archive (read-only): `/home/abdo/projects/PtahCode/.ptah/specs/TASK_2026_2492_b6ba/`

## History that matters

- Commit `047db7fcf5` (2026-12-16) made the PLAN LIMITS section "a strip that opens to a ledger".
  The ledger drew ten-segment rows.
- Commit `1ad6876c5a` (2026-12-16) replaced the strip and the ledger with the V2 dials, because the
  user chose prototype V2 at that time. It deleted
  `inspector-limits-ledger.component.ts` (319 lines) and its spec (281 lines).
- The view model kept `LEDGER_SEGMENTS = 10` and `InspectorLimitCell.filledSegments`
  (`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts:31,48–49,213–223`).
  Thus the data for the bars exists today. Only the view is missing.
- Why the ledger went: the user rejected the "strip closed, ledger open" design as one package
  on 2026-12-16. The five recorded defects were all defects of the closed chip strip. The capture
  that the user judged did not show the ledger. No broken, duplicate, performance, accessibility
  or data reason is recorded. Evidence: `TASK_2026_2492_b6ba/before-after.md:71–102`, the message
  of `1ad6876c5a`, and PR #1865. Details are in `implementation-plan.md` Part 0.
- Ptah already had this design. The deleted ledger drew ten-segment rows with `data-state` inks
  and a dashed outline for unconfirmed windows. The V4 prototype is the prototype of that same
  component (concept D), so this work is closer to a restore than to a new feature. The reuse
  table is in `implementation-plan.md`, after the recommendation.
- ESTABLISHED 2026-12-19: the user confirmed that the move to the charts was his own deliberate
  decision to keep the chart form only. Now he wants "a simple toggle beside the title" that
  shows the pie-chart form or the progress-bar form, and he does not want to replace anything
  again. Dials stay the default. The toggle is purely additive.
- Scope: 2 phases. Phase 3 (dials fixes) is dropped and tracked in TASK_2026_2539_59dd.
- Recommendation: adapt the deleted ledger (restore, then close four view gaps), not restore it
  as-is and not write a new one.
- Dropped fields: the account email and the last-refusal time have no data source. They are not
  in this task. They need new plumbing in a separate task if the user asks for them.

## Documents in this folder

- `research-a-component-data.md` — the component, the data flow and the prototype field map
  (Codex lane 7e1630e9, verified by the coordinator).
- `research-b-settings-tokens.md` — the display settings, the token audit, the theme mechanism and
  the accessibility patterns (Codex lane 4b2ef300, verified by the coordinator).
- `implementation-plan.md` — the plan, the phases, the risks and the open questions.

## Status

Rounds 1 and 2 were investigation and plan only. On 2026-12-19 the user approved the plan and
decided every open question (see "Decisions" in `implementation-plan.md`). Phase 1 is in work.
