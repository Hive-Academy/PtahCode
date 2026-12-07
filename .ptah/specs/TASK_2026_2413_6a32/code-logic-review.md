# Code Logic Review — `TASK_2026_2413_6a32`

Kanban column width bugfix: fixed lane widths (`w-[242px]`, `min-[1100px]:w-[220px]`)
replaced by host-level flex sizing (`flex-1 basis-0 min-w-[220px]` expanded, `flex-none`
rail), inner section now `min-w-0 flex-1`. Two files changed:
`libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts` and its spec.

## Verdict

**APPROVED** — score 9/10. The implementation satisfies K1 criteria 1–6 by code reading,
the focused spec passes (17/17), and no other layout consumes the changed component.
Band justification: this is not a 10 because the one new state-dependent behaviour
(host classes now flip with `collapsed()`) is asserted only on fresh component instances,
never across a live rail↔lane transition (Finding 1), and real rendering evidence
(K1.7 screenshots) is still pending with the visual-review step. It is well above the
7–8 band: no correctness gap was found in the sizing chain, the scroll behaviour, or
any consumer.

## Review family

- Reviewer: kimi (this lane)
- Implementer: claude (frontend-developer subagent)
- Different families: yes.

## Findings

1. **Minor — the rail↔lane host-class transition is untested.**
   `task-column.component.spec.ts:225-250` asserts the expanded host classes
   (`flex-1 basis-0 min-w-[220px]`) and the rail host classes (`flex-none`, not `flex-1`)
   only on freshly created components. The diff makes the host element's classes depend
   on `collapsed()` for the first time (`task-column.component.ts:35-37, 218-222`); a
   live flip (Cancelled's last task is cancelled/restored, or a filter starts/stops
   hiding its tasks) swaps both the template branch and the host classes. The mechanism
   is sound — the template's own `@if (collapsed())` read at
   `task-column.component.ts:46` subscribes the view, so the same change-detection pass
   re-evaluates the host binding — but if that ever regressed, the symptom would be a
   58px rail inside a growing `flex-1` host or a full lane frozen at content width:
   silent, no error. Fix suggestion: in the spec's `lane layout` block, create one
   `cancelled` component, assert `flex-none`, then `setInput('tasks', [makeTask(...)])`
   + `detectChanges()` and assert `flex-1` / not `flex-none` (and the reverse).

No Blocking, Serious or Moderate findings.

### Checks from the assignment, resolved

- **K1.1 shared width** — host `flex-1 basis-0` (`task-column.component.ts:221`);
  equal distribution with a common floor. ✔
- **K1.2 min width + horizontal scroll** — `min-w-[220px]` on the host
  (`task-column.component.ts:221`); the lanes container is `flex h-full items-stretch
  gap-3 overflow-auto p-4` (`task-board.component.ts:70`), so below ~6×220px + rail +
  gaps the row overflows into a horizontal scrollbar instead of squeezing lanes. ✔
- **K1.3 cards fill the column** — section is `min-w-0 flex-1` inside the now-flex host
  (`task-column.component.ts:72`); the card `<article>` carries no width class
  (`task-card.component.ts:170-171`) and stretches in the column-direction scroll
  container (`task-column.component.ts:101-103`). ✔
- **K1.4 rail stays 58px, doesn't grow** — host `flex-none` (`:220`), rail section
  `w-[58px]` unchanged (`:48`); `flex: 0 0 auto` sizes the host to its 58px content. ✔
- **K1.5 list view unchanged** — no list-view file in the diff; the only template usage
  of the component is the board (see below). ✔
- **K1.6 specs updated** — fixed-width assertions replaced by host-class assertions;
  negative assertions pin the removed classes (`spec.ts:225-250`). ✔
- **K1.7 screenshots** — not part of this diff by design; owned by the visual-review
  step (context.md flow), and implementation-notes.md records it as not done. Not a
  defect of this change; visual confirmation of width/scroll remains open evidence.
- **Host `[class]` semantics (check 2)** — Angular's styling algorithm merges a
  component's host `[class]` with classes the consumer writes on the host element
  (static or bound); the binding adds/removes only the names it set and never strips a
  consumer's classes. The sole consumer (`task-board.component.ts:75-92`) passes no
  `class`/`[class]` at all, so nothing is overwritten in either direction. ✔
- **Height/scroll (check 3)** — bounded-height chain is intact: container `h-full` →
  host `flex h-full min-h-0` → section `flex h-full min-h-0 flex-1 flex-col` → scroll
  div `min-h-0 flex-1 overflow-y-auto` (`task-column.component.ts:48/72/102, 220-221`).
  `h-full` on the host resolves against the container's content box, the same size the
  old `items-stretch`-stretched host had. Per-column vertical scrolling preserved. ✔
- **Other usages (check 4)** — grep for `ptah-task-column` across the repo: template
  usage only at `task-board.component.ts:75`; the other hit is a tag-name query in
  `tasks-view.component.spec.ts:2056` (counts six lanes, queries the rail by
  `data-testid`) which host classes cannot break. No `.css`/`.scss`/`.html` file
  targets the selector. ✔

## Five logic questions

1. **How does this fail silently?** The one silent-failure shape introduced is a stale
   host class after a `collapsed()` flip (Finding 1) — wrong lane width, no error.
   Framework mechanics make it unreachable today. A second theoretical silent path —
   Tailwind failing to generate a dynamically built class — does not apply: every host
   class token, including the arbitrary value `min-w-[220px]`, appears verbatim in
   scanned source (`task-column.component.ts:220-221`).
2. **What user action produces unexpected behaviour?** Narrowing the window below the
   lanes' combined minimum now scrolls the board horizontally instead of compressing
   columns — that is the specified K1.2 behaviour, not a surprise. Cancelling the last
   Cancelled task or filtering its tasks flips rail↔lane; traced sound (see Finding 1
   for the missing test pin). No unexpected behaviour found.
3. **What input data produces a wrong answer?** The layout is not data-driven beyond
   `collapsed()` = cancelled ∧ 0 visible ∧ 0 hidden (`task-column.component.ts:210-215`,
   unchanged). Boundary case: a Cancelled lane whose tasks are all filter-hidden stays
   expanded with the "N hidden by the filter" copy — pre-existing intended behaviour,
   and the host class follows the same computed, so width and content cannot disagree.
4. **What happens when a dependency fails?** No runtime dependencies — presentational
   component. The build-time dependency (Tailwind content scan) is covered in Q1.
5. **What is missing that the requirements never mentioned?** No maximum lane width:
   on very wide boards lanes grow unbounded (implementation-notes.md:9 records this as a
   deliberate choice, and K1.1's "share the available width" supports it). Recorded
   here so the decision is visible to visual-review; not a defect.

## Checks run

- `git diff` / `git status` in the worktree — confirmed the change is exactly the two
  named files (28 insertions, 12 deletions); no other modified or stray files.
- Read in full: `task-column.component.ts`, `task-column.component.spec.ts`,
  `task-board.component.ts`; relevant excerpts: `task-card.component.ts` (root element
  classes), `tasks-view.component.spec.ts:2020-2089` (board-embedding assertions).
- Repo-wide greps: `ptah-task-column` (usages), `242px|1100px` (stale references — none
  remain in tasks-ui source or specs), `task-column` in `*.{css,scss,html}` (no
  selector styling anywhere).
- `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand
  --coverage=false --runTestsByPath
  libs/frontend/tasks-ui/src/lib/components/board/task-column.component.spec.ts` —
  **17/17 passed**, including the two rewritten lane-layout assertions.
- `ptah_get_diagnostics` on the two changed files — **inconclusive**: the TypeScript
  check exceeded its 1024 MB memory limit even scoped to two files. Mitigating
  evidence: the jest run compiled and executed the component and spec, and
  implementation-notes.md records the implementer's scoped typecheck/lint/template
  verifies as passing. Residual uncertainty is limited to type errors jest's transform
  would not catch, which the diff's surface (one computed, one host metadata entry)
  makes unlikely.

## Decisions

- Treated K1.7 (before/after Electron screenshots) as out of scope for this review: the
  task flow in context.md assigns it to the visual-review step and the assignment's
  check list covers criteria 1–6 only. Reversible: visual-review can still reject.
- Accepted the implementer's reported typecheck/lint results after `ptah_get_diagnostics`
  failed on memory, backstopped by the passing spec run (evidence above). Reversible:
  a later scoped typecheck can re-verify.
- Ran only the focused column spec, not the 2110-line `tasks-view.component.spec.ts`:
  its board-related assertions query by tag name and `data-testid` exclusively
  (verified by reading), so host classes cannot affect them.
