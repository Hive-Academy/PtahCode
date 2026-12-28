# Foundation fix round

Worktree: the directory that holds this task folder. Edit only inside it.

## Objective

Fix the six findings in `code-logic-review.md` (same folder). Read it first. It has the exact
file, line, failure and proposed fix for each finding. The working tree already holds your first
delivery plus small coordinator edits in `list-detail.component.ts`, its spec, and
`inbox-layout.component.ts`. Keep those edits.

`compact` = `(max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px)`.
A phone in landscape (844x390) is `compact` although it is wider than 768 px. That case causes
findings 1, 2 and 3.

## Required result

1. **Machines.** In `machine-overview.component.ts` the "All machines" button is visible below
   768 px and in every `compact` viewport. In `machines-view.component.ts` the focus move after a
   selection uses the same condition.
2. **Reviews.** In `review-run-header.component.ts` the "All runs" button is visible below 768 px
   and in every `compact` viewport. Check the focus move on open and on back in
   `review-runs-page.component.ts` for the same width assumption, and correct it if it exists.
3. **`PtahListDetailComponent`.** One single-pane condition: container narrower than `splitAt`, or
   `compact` matches. Use it for the focus move to Back, the focus return to the row, and the
   transition check (portrait to landscape, height change). Do not add an import from
   `libs/frontend/core` if it creates a dependency cycle or a module-boundary error. In that case
   use `matchMedia` with one exported constant in the ui lib, guard for hosts without
   `matchMedia`, remove the listener on destroy, and pin the constant to
   `LAYOUT_BREAKPOINT_QUERIES.compact` in a parity spec.
4. **Fixed-size parents.** Correct each location that finding 4 lists, in `compact` only:
   grow the parent (`compact:min-h-11`, `compact:h-auto`), or let the row wrap. For the attachment
   remove button and the file tag, a 44 px target must not cover the thumbnail or overflow the
   chip: restructure in `compact` only, for example a target that is 44 px but placed beside or
   below the content. Verify each location in the code. If one is not a real defect, change
   nothing there and say why in the report.
5. **Form controls.** Move the 44 px minimum height for `ptahInput`, `ptahSelect` and the
   `<ptah-select>` trigger out of the `(pointer: coarse)` block and into the control style sheets
   under the `compact` query. Use specificity, not `!important`, when it is enough. Keep the 16 px
   font rule in the coarse block. A textarea or a checkbox must not change.
6. **Specs.** Landscape focus tests for `list-detail`; Back visibility tests for Machines and
   Reviews; a parity check of the media queries in the component `styles` with
   `LAYOUT_BREAKPOINT_QUERIES.compact`; a specificity or order assertion for the button and form
   control rules.

At `medium` and `expanded` nothing changes. Never put a `compact:` class and an
`sm:/md:/lg:/min-[…]/max-[…]` class for the same property on one element without `!` on the
`compact:` class: the older variant wins.

## Write set

The files named in `code-logic-review.md`, their spec files, `ptah-form-controls.css`,
`ptah-select.css`, and the files of your first delivery. Nothing else. Do not touch
`libs/frontend/chat/src/lib/services/**`, `molecules/chat-input/**`, `organisms/message-bubble/**`,
`organisms/transcript/**` or `molecules/turn/**`: another session owns them.

## Checks

Never run `npm run verify`, `nx`, a build, `serve` or e2e. Focused only:

- `node scripts/verify.mjs --exec --task f-fix -- npx jest --config <project jest config> --runInBand --coverage=false --runTestsByPath <specs>`
- `npx tsc --noEmit --project <lib>/tsconfig.lib.json` for each changed lib
- `npx eslint <changed files>`

Never run `git commit`, `git push`, `git stash`, `git restore`, `git checkout`, `git reset`,
`git clean` or a `gh pr` command. The coordinator commits.

## Deliverable

`foundation-fix-report.md` in this task folder. Create it early as a skeleton. For each finding:
what changed with file and line, or why nothing changed. Then the check results with exit codes,
a visual check list, and `## Decisions`. The repository is public: no home paths, account names or
email addresses in it. Reply `WROTE: <path>` and one line.
