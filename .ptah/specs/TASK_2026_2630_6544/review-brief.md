# Review brief: Apps, Bots, Analytics and Voice on a phone (B8)

Review only. Change no product file. Worktree: the directory that holds this task folder.

- Diff: `git diff -- libs apps`. Codex wrote it (`b8a-brief.md`, `b8b-brief.md`, `b8a-report.md`, `b8b-report.md`). A Claude coordinator added small edits in
  `libs/frontend/ui/src/lib/foundation/page-header.component.ts`, `dashboard-grid.component.html`, `dashboard-toolbar.component.ts` and `command-center-start.component.ts`.
- `command-center-page.component.css` was also reformatted from one line per rule. Compare the rules with `HEAD` by content: no rule outside the `compact` query may change, disappear or move in the cascade.
- Design: `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 4.4 to 4.6, 6, 7, 8. Check the claims of the reports, do not trust them.

`compact` = `(max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px)`. So 844x390 is compact although it is wider than 768 px.
A foundation change on another branch gives every `ptahButton`, `ptahIconButton`, `ptahInput` and `ptahSelect` 44 px in `compact`. Do not report those.

## Look for

1. Apps: the MCP App frame must never reload or lose state on a pane switch, rotate or breakpoint change. A hidden pane must not keep focus or stay in the tab order. No sandbox or permission change. The saved split width is never written in compact.
2. Bots: the unsaved-changes guard, the save bar and the Back control still work in every state. Global `::ng-deep` rules stay inside their host.
3. Voice: dock, stop and microphone are reachable at 390x844, 360x740 and 844x390. Consent, reduced motion and the animation frame logic do not change. Canvas size after a height change.
4. Analytics: no cut-off figure, label or reset time. Tables scroll inside their own box.
5. A width-only condition (`md:`, `min-[768px]`, container query, `matchMedia`) that is wrong at 844x390.
6. `compact:` and `sm:/md:/lg:/min-[...]/max-[...]` on the same property of one element without `!`: the older variant wins in this Tailwind build.
7. Any change at 640 px and wider with a height of 500 px or more. There must be none, except a `title` for a truncated name.
8. Specs that pass without testing the behavior they name.

## Checks

Never run `npm run verify`, `nx`, a build, `serve` or e2e. Focused Jest only, through `node scripts/verify.mjs --exec --task b8-review -- npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>`.
Never run a git command that changes the tree, index, stash or branch, and no `gh` command.

## Deliverable

`code-logic-review.md` in this folder, created early as a skeleton. First line: the `Reviewed-Run:` value from your task, copied as it is.
Then scope and checks, then numbered findings: severity (Blocking, Serious, Moderate, Minor), file and line, concrete failure (steps and wrong result), fix.
Report only failures you can show in the code. Last line: `Verdict: APPROVED` or `Verdict: REVISE`. No home paths, account names or email addresses: the repository is public.
