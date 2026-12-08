# Kanban task card redesign — notes

## What changed

| File | Change |
| --- | --- |
| `libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts` | Lane minimum width 220px → 260px (`min-w-[260px] flex-1 basis-0`). Lane padding `p-3` → `p-2`, header `pb-3` → `pb-2`, card gap `gap-2.5` → `gap-2`. The collapsed 58px Cancelled rail is unchanged. The board's lanes container still scrolls horizontally when it is narrower than the sum of the minimums. |
| `libs/frontend/tasks-ui/src/lib/components/board/task-column.component.spec.ts` | Asserts the 260px minimum, `p-2` and no `p-3`, and that 220px is gone. |
| `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts` | Card padding `p-3` → `p-2.5`. Title is 13px semibold, leading 1.35, `line-clamp-3`. Meta text is 11px. Adds a status pill, a tinted type badge with a glyph, an estimate size pill with a 5-tick scale, an executor pill with an initial avatar, and a todo progress bar in the sessions row. The rollup and dependency badge move into the new stats strip. |
| `libs/frontend/tasks-ui/src/lib/components/board/task-card-stats.component.ts` (new) | Presentational stats strip: sub-task ring (the rollup control), dependency count, related count and updated age. Each cell renders only with data. |
| `libs/frontend/tasks-ui/src/lib/task-presentation.ts` | `TASK_TYPE_TONES`: badge tone per task type. |
| `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` | Updated the clamp and surface-token tests. Added a `badges and stats` suite and todo-bar assertions. |

## Card layout, top to bottom

1. **Header**: the 24x24 checkbox, then the status pill (dot and word in `TASK_STATUS_INK`), then the pending spinner, the bulk outcome badge, the validation warning and the status menu.
2. **Parent crumb** (when declared): 11px mono.
3. **Title**: 13px semibold, up to 3 lines. Below it the folder id in 11px mono. The title button is still the keyboard open target and roving focus root, and its `::after` overlay still covers the card.
4. **Meta row**: the type badge (soft tint, an edge in the same ink, a glyph per type), the estimate pill (5 ticks lit up to the size, then the letter), the executor pill (initial avatar and name), and the duplicate marker.
5. **Labels**: `labelChipClass` chips at 11px medium, capped at 7.5rem (was 6rem), at most 3 chips and then `+N`.
6. **Stats strip** (only with data): the sub-task ring button `1 / 3 sub-tasks`, `2 dependencies`, `1 related`, and the updated age right-aligned, e.g. `3d ago`.
7. **Linked sessions**: phase dots, count and phase words, then the todo bar above `Todos 2/5 · …`, and the PR link. Text is now 11px.
8. **Footer**: Isolate and Start/assign for backlog and blocked tasks, otherwise the status footer.

## Design choices

- **Hierarchy over decoration.** The title is the only 13px semibold text. Numbers in the stats strip are 12px semibold. Their words, the ids and the chips are 11px. The card stays one surface with no nested box around the stats, so it does not turn into a card inside a card.
- **Status pill.** It uses `TASK_STATUS_INK`, the per-theme measured status text inks, as both the text and a `color-mix` 10% fill and 45% edge of the same ink. It is deliberately not a `ptahBadge`, which owns its own ink. The word carries the meaning, and the dot reinforces it.
- **Type badge.** `ptahBadge` soft tone from `TASK_TYPE_TONES`, with a forced edge from `color-mix` of the ink. Six tones cover eight types, so FEATURE/SAAS_INIT and REFACTORING/DEVOPS share a tone. Each type has its own lucide glyph (Sparkles, Bug, Wrench, BookOpen, FlaskConical, Server, Rocket, Palette), so a shared tint still differs by shape and word. A missing type is a `warn` badge with an AlertTriangle glyph and the words "no type".
- **Estimate.** Five ascending ticks from `TASK_ESTIMATES` order. They show order only, never a point value, as the existing comment requires. The ticks are `aria-hidden`. The letter is the value, and the title names the size in words.
- **Charts and text equivalents.** The rollup ring is `ptah-ring` `bare`, so it is `aria-hidden` with no role. The rollup button keeps its full sr-only sentence. The todo bar is `aria-hidden`: the visible `Todos 2/5` line and the row's note name carry the value. The updated cell has an sr-only "Updated" prefix and a `<time datetime>` element.
- **No per-card timer.** The updated age is computed from `Date.now()` when the task input changes, not from the shared 1 s clock. A board with hundreds of cards would otherwise recompute every card every second. At day precision a slightly stale age is harmless.
- **No hard-coded colours.** Everything uses surface-*, `base-content`, the state ink utilities, the `--ptah-*` badge inks and `color-mix` of `currentColor`.

## Contrast

- The status pill text uses `TASK_STATUS_INK`, already audited for text in both themes (design-spec D29). The 10% fill of its own ink lowers contrast slightly against plain surface-2. This was not re-measured. A visual review in Electron on dark and anubis-light should confirm it.
- The type badge inks come from the badge family tokens, audited by TASK_2026_957. The label chips keep the hand-audited `LABEL_CHIP_CLASSES`.
- Meta text uses `text-base-content-muted` and `text-base-content`, as before.

## Invariants kept

Checkbox 24x24 (`h-6 w-6`), the title `::after` overlay and the z-raised siblings, roving tabindex on every focusable node (now including the rollup in the stats component), bulk outcome badge, pending spinner, status menu, Start/Isolate/assign, PR link, parent crumb, and the four body blocks of a bare card (the stats strip renders only with data).

## Verification

| Command | Result |
| --- | --- |
| `npm run verify -- --related -p tasks-ui` (log `.ptah/tmp/card-related.log`) | First run: 3 failed and 753 passed. Two failures were a real defect, adjacent spans reading "2dependencies", fixed in the template. One was the surface-token spec still expecting `p-3`, updated. Final run: **23/23 suites, 756/756 tests passed**. |
| `npm run verify -- -t lint,typecheck -p tasks-ui` | **2/2 tasks succeeded.** Lint: 0 errors, 6 warnings, all `max-lines` or `no-useless-assignment`. `task-card.component.ts` already exceeded `max-lines` before this change and is now 1065 counted lines. |
| `npm run verify -- -t typecheck-templates -p ptah-extension-webview` | **1/1 task succeeded.** |

Not run, as the brief requires: no build, serve or e2e, and no visual check in Electron.

## Fix pass (visual review M1-M4, m1-m4; code review Moderate #1-#2, Minor #4-#5)

| Finding | Change |
| --- | --- |
| M4 lane width | `task-column.component.ts` host `min-w-[260px]` → `min-w-[240px]` (comment and spec updated; the spec also asserts 260px is gone). Six lanes now need 6 x 240 + 5 x 12 + 32 = 1532px, which fits a 1600px window when the Cancelled lane has tasks. |
| M1 updated age row | New `TaskCardUpdatedComponent` (in `task-card-stats.component.ts`, testid `task-card-stat-updated` kept). The card's `updatedPlacement` computed picks one place for the age: the actions footer between Isolate and Start (`ml-auto`) on startable cards; the stats strip when the card has no footer and has a count; else the end of the meta row (projected into the badges component). `hasTaskCardStats` no longer counts the age, so the age alone never creates the strip. `hasUpdatedAge` is the single parse check (also resolves code review Minor #8). |
| M2 duplicated status | The non-startable footer (`statusFooterIcon` and the "In Review"/"Done" line) is removed; the header pill names the status. The startable footer (Isolate, Start, assign) stays and now carries `data-testid="task-card-actions"`. |
| M3 ring track | `<ptah-ring class="[--ptah-ring-track:color-mix(in_oklch,currentColor_28%,transparent)]">`: base-content at 28%. Size stays `inline` (20px): `xs` is 24px, the full height of the `btn-xs` rollup button, so it would overflow its border. |
| m1 / m3 label chips | `max-w-[9rem] min-w-[1.5rem] justify-center`. |
| m2 executor initial | `h-4 w-4` disc, `text-[9px]`. |
| m4 edges | Status pill and type badge edges `color-mix(... currentColor 60% ...)` (pill was 45%, type badge was 40%). Edges only: text inks are unchanged, so text contrast (light amber 4.52:1) is unchanged. The type badge edge is a class on the badge, not in `TASK_TYPE_TONES`, which holds tones only. |
| Code review Moderate #1 | Dependency and related cells and the updated cell are `relative z-10`, as the card body raises its controls, so their `title` tooltips sit above the title's `::after` overlay. Clicks elsewhere still open the card. |
| Code review Moderate #2 | The meta row (type, estimate, executor, duplicate marker) moved into `task-card-badges.component.ts` (OnPush, signal inputs, `<ng-content>` at the row end), with `task-card-badges.component.spec.ts`. The host carries `data-testid="task-card-meta"`, so the card body keeps four blocks. `task-card.component.ts` went from 1374 to 1244 lines (ESLint counts 952; `max-lines` still warns at 700). |
| Minor #4 executor initial | `Array.from(name.trim())[0] ?? ''`. A blank name renders no disc. |
| Minor #5 todo percent | `Math.max(0, Math.min(100, ...))`. |

### Fix-pass verification

| Command | Result |
| --- | --- |
| `npm run verify -- --related -p tasks-ui` (log `.ptah/tmp/card-fix-related.log`) | First run: 1 failure, my new footer test counted "In Review" in the whole card, but the status menu lists every status word. Changed to assert the body has no `border-t` footer block. Final: **24/24 suites, 770/770 tests passed**. |
| `npm run verify -- -t lint,typecheck -p tasks-ui` | First run: typecheck failed (`input<TaskSpecSummary['estimate']>(null)`; the fields are optional, not nullable). Defaults changed to `undefined`. Final: **2/2 tasks succeeded**. ESLint on the changed files: 0 errors, 1 warning (`max-lines`, `task-card.component.ts`, 952 > 700). |
| `npm run verify -- -t typecheck-templates -p ptah-extension-webview` | **1/1 task succeeded.** |

Not run: build, serve, e2e and a visual check in Electron. The new placements (age in footer, stats strip and meta row) and the ring track want a visual re-check.

## Fix pass 2 (re-check B1, S1, S2, M1-M3)

Kept the coordinator's uncommitted edit: the status pill binds one static `[class.text-…]` per status, because the ui-class-audit rejects `[class]="statusInk()"`. No new dynamic `[class]` or `[ngClass]` was added.

| Finding | Change |
| --- | --- |
| B1 + S2 updated age | The age has one place on every card: the header row, right-aligned in the end group before the warning icon and the status menu (`data-testid="task-card-header-end"`). It is gone from the footer, the stats strip and the meta row. `updatedPlacement` became `hasAge`. The stats strip lost its `updated` input, and the badges component lost its `<ng-content>` slot and that spec. `TaskCardUpdatedComponent` shows a compact age (`17m`, `3d`, `2mo`, `now`) through the new `compactAge()`, with no icon. Its host has `role="note"`, `aria-label="Updated 3d ago"` and `title="Updated 3d ago (<absolute time>)"`. The visible `<time datetime>` is `aria-hidden`. It keeps `data-testid="task-card-stat-updated"`, `relative z-10` and `shrink-0`. |
| Header fit at a 190px body | The row is `flex-nowrap` (`data-testid="task-card-header"`). The checkbox, the pending spinner, the end group and the age are all shrink-0, and the status pill (`min-w-0`, word in a `truncate` span) is the only item that shrinks. Worst case: checkbox 24 + pill margin 6 + spinner 16 + age ~27 + warning 12 + menu 32 + 5 gaps 20 = 137px, which leaves about 53px for the pill. "In Progress" (~84px) ends in an ellipsis when the spinner and the warning are both shown, and fits whole without them. Specs pin these classes. jsdom cannot measure the layout, so the fit still needs a rendered check. |
| B1 footer fit | The age is gone from the footer. The Isolate label is `min-w-0` and its word truncates. The Start/assign `join` is `shrink-0` (`data-testid="task-card-start-group"`). No in-flow element of the row has a fixed `w-*`. Only the 12px icons inside buttons and the out-of-flow agent menu do, and a spec checks this. Isolate ~62 + gap 8 + Start/assign ~96 = ~166px of a 190px body. |
| M1 ring track | `--ptah-ring-track` mix 28% → 50% (`color-mix(in_oklch,currentColor_50%,transparent)`). This is the review's computed light-theme figure for 3:1. Dark needs 36%, so 50% clears both themes. The figure was computed, not rendered. |
| M2 light badge borders | Left as is. The word inside the pill or badge carries the meaning (light text at 4.52:1 or more), and the 60% border is decorative, so SC 1.4.11 does not need it at 3:1. |
| M3 label chips | Removed `justify-center` and added `text-center`. `min-w-[1.5rem]` and `max-w-[9rem]` are kept. The text now sits in a `<span class="ptah-badge-text flex-1">`, because the badge CSS (`ptah-badge.css`) says direct text in an inline-flex badge cannot show an ellipsis. `flex-1` lets `text-center` centre a short label, and a long label ends in an ellipsis on the right. |
| S1 lane width | Not changed. The lane minimum stays `min-w-[240px]`. When all six lanes are populated, the board scrolls horizontally by design: 6 x 240 + 5 x 12 + 32 = 1532px against a 1504px scroller at 1600. The cards need the 240px for the header and footer fits above. |

### Decisions

- **Compact age has no icon.** Options: keep the 12px History icon, or drop it. Dropping it saves 16px of header width. The name and title say "Updated …". Reversible.
- **Age host is `role="note"` with an `aria-label`.** A bare `aria-label` on a generic span is not reliably announced. The card's sessions summary already uses `role="note"` with a label. Reversible.
- **`TaskCardUpdatedComponent` stays in `task-card-stats.component.ts`.** A new file would start at a 0 baseline in the ui-class-audit. Reversible.

### Fix-pass-2 verification

| Command | Result |
| --- | --- |
| `npx ts-node --transpile-only tools/ui-class-audit/check-ui-classes.ts` | exit 0. `TOTAL 790 blocked token(s) across 202 file(s); 0 token count(s) over baseline`. Raw-spacing: `TOTAL 470 … 0 over baseline`. `task-card.component.ts` `<dynamic>=2 (ok)`, unchanged. |
| `npm run verify -- --related -p tasks-ui` (log `.ptah/tmp/card-fix2-related.log`) | First run: 1 failure, in my own footer-width spec. Its regex matched `min-w-0` and icon `w-3`. I rewrote it to check class tokens of in-flow elements. Final, after prettier: **24/24 suites, 784/784 tests passed**. |
| `npm run verify -- -t lint,typecheck -p tasks-ui` | **2/2 tasks succeeded.** ESLint on the changed files: 0 errors, 1 warning (`max-lines`, `task-card.component.ts`, 962 > 700, already present). |
| `npm run verify -- -t typecheck-templates -p ptah-extension-webview` | **1/1 task succeeded.** |

Not run: build, serve, e2e and Electron. The header and footer fits at a 190px body, the label ellipsis and the 50% ring track all need a rendered re-check.
