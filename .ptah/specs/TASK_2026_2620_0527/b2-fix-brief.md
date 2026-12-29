# B2 fix round 1

Source: `b2-review.md` (same folder). Same rules, checks and forbidden commands as
`b2-brief.md`. Write a failing spec first for each behavior fix.

## Fix

1. Finding 1 (Git sheet modal): trap focus in the sheet (CDK `cdkTrapFocus`), make the compact
   top bar and the shell body `inert` while it is open, keep Escape working, return focus to the
   opener on close. The opener is the More button, because the menu item unmounts.
2. Finding 2: close the navigation drawer when the breakpoint leaves `compact` (to `medium` or
   `expanded`), with no focus restore to a removed opener. Also close the compact Git sheet on
   that transition. Cover compact to medium in a spec.
3. Finding 5: `openCompactGit()` closes the navigation drawer.
4. Finding 6: the workspace row menu moves focus to its item on open, closes on any click
   outside the menu and its trigger, and on Escape, and returns focus to the trigger on Escape.
5. Finding 7: drop `role="radio"` / `role="radiogroup"`; mark the active workspace button with
   `aria-current="true"`.
6. Finding 9: `aria-controls` must name an element inside the open dialog panel (put the id on
   the drawer's content root), and set it only while the drawer is open.
7. Finding 3: do NOT add the refusal message now. B3 owns it (decision 22). Remove the unused
   optional `workspaceSwitchError` hook from `workspace-sidebar.component.ts` and its spec.

## Do not change

- `KNOWN_OVERFLOW` (finding 4): a guard run after the change passed, so the removed entries are
  proven.
- `pr-0.5` (finding 8): it restores the pixel position of the desktop icons.
- The `[data-ptah-button]` style rules added in the last commit (measured touch targets).

## Report

Append `## Fix round 1` to `batch-1-report.md`: files, specs, exit codes.
