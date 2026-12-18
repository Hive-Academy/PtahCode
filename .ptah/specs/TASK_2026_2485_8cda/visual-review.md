# Visual Review - TASK_2026_2485_8cda (Session budget card, text-only change)

## Verdict
PASS. Approved with one minor finding. Text fits and nothing is clipped or overflowing in either theme at the default Electron window (1200x738). Both themes are readable.

## Commands run (all under `node scripts/verify.mjs --exec --task visual-2485 --`)
- AFTER (task worktree, 3f13d3b049): `bash -c 'npx nx build-dev ptah-electron && node scripts/copy-wasm.js dist/apps/ptah-electron && npx nx copy-renderer-dev ptah-electron'` -> exit 0 (log .ptah/tmp/build-after.log)
- BEFORE (detached worktree <repo>/.claude-worktrees/visual-base-2485 @ 9d7898d424, node_modules symlink -> <repo>/node_modules, verified): same build command -> exit 0. This worktree was NOT removed (needs user approval).
- Existing `settings-field-info.shot` (design-preview config), after phase: exit 1. It fails on a stale assertion, "Session budget grid columns at 1168" (expected 2, got 1), at emulated width 1168. It did not reach the info-popover step. Not used for the verdict.
- Existing `settings-field-info.shot`, before phase at base: exit 1. It fails at the info-popover step because the selector looks for `[role=dialog]` inside the field, and the popover is rendered outside the field. The same selector flaw hits the after run. It did not reach the info-popover step. Its jpgs are in raw-before/raw-after.
- Custom scenario (copied to the task folder at visual/scenario/card.shot.ts and card.config.ts; run from git-ignored .ptah/tmp copies in each worktree): `npx playwright test --config .ptah/tmp/card-<phase>/card.config.ts` -> exit 0 for after and for before. Two earlier attempts failed with module resolution and popover selector problems in my script; they were fixed and rerun.
- Nothing was added to the repository source tree.

## Screenshots (visual/)
- before-dark.png, before-light.png: Session budget card at base, with the old labels and an empty Compact window.
- after-dark.png, after-light.png: card after the change. The label reads "Request a handoff automatically" and the help is the new text. Compact window shows 200000.
- before-dark-tooltip.png, before-light-tooltip.png: Compact window info popover at base ("Advisory only until set; ...").
- after-dark-tooltip.png, after-light-tooltip.png: popover open at the new text ("Defaults to 200,000 tokens at the Tighten stage. Clear the field to keep Tighten advisory only.").
- report-before.json, report-after.json: measured metrics. raw-before/ and raw-after/ hold the jpgs from the existing shot.

## Findings
1. Minor: the auto-handoff hint (`#session-budget-autoHandoffAtLimit-hint`) now wraps to 3 lines (60px, up from 2 lines at 40px). The last line is the single orphan word "run." Nothing is clipped, and the card grows by 20px. Same in both themes. Optional: shorten the copy to fit 2 lines.
2. Info: the Compact window info popover (320x48) is inside the viewport and its text is not cut (measured). By design it overlaps the neighbouring Handoff-at field while open. This is normal popover behaviour and not a regression.
3. Info: the card's lower part (Compact window range hint and beyond) is cut off in the section screenshots by the 738px window, not by the layout. The Compact window field with the value 200000 and its label floated are visible and correct in both themes.
4. Info: the existing `settings-field-info.shot` is stale on the 1168 two-column assertion and the popover selector. Not caused by this change as far as measured, since the base build also fails at the popover step.
- Measured: rootOverflowX = 0 in both themes. The only clipped elements are the `.sr-only` nodes, which are intended.

## Not checked
- Other widths (784/1168/1824 via emulation) for the new text were not captured with the custom scenario. The new text could wrap further at narrow widths.
- Contrast was judged visually only (not computed).
- The full card below Compact window was not shown at the default window size.
- The existing shot's after-phase assertions (one-line hint, 2 columns at 1168) were not satisfied or investigated. The hint is now 3 lines at 1200 wide, which would also break its "1 line at 1168" check.

## Recheck (fix round)

**Verdict: PASS.** The help text is now 'Requests one handoff per session at the Handoff stage. It arrives at the next turn, even while lanes run.' The hint wraps to 2 lines in both themes at 1200x738. The orphan word "run." is gone. The light screenshot was inspected and shows "...It arrives / at the next turn, even while lanes run." Nothing is clipped, and rootOverflowX = 0 in both themes. The only clipped nodes are the intended `.sr-only` elements. The dark screenshot was not opened; the dark result comes from the measurement only (same height and line height as light).

| Theme | Hint lines | Hint height | Line height |
| ----- | ---------- | ----------- | ----------- |
| dark  | 2          | 40px        | 20px        |
| light | 2          | 40px        | 20px        |

The hint is back to 40px, down from 60px with 3 lines in the earlier round.

Screenshots: visual/after-fix-dark.png and visual/after-fix-light.png (git-ignored).

Commands (all run under `node scripts/verify.mjs --exec`):
- `--task visual-2485-recheck -- bash -c 'npx nx build-dev ptah-electron && node scripts/copy-wasm.js dist/apps/ptah-electron && npx nx copy-renderer-dev ptah-electron'` -> exit 0 (log .ptah/tmp/build-recheck.log)
- `--task visual-2485-recheck-shot -- npx playwright test --config .ptah/tmp/card-after/card.config.ts`, with SHOT_PHASE=recheck and SHOT_OUT=.ptah/tmp/recheck-out -> exit 0 (1 passed; log .ptah/tmp/shot-recheck.log)

Not rechecked: widths other than 1200, and contrast. No source files were edited and nothing was committed.
