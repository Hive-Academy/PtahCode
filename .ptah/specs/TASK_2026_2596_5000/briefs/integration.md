# Integration of the remaining batches (H, S, R)

Binding, in this order: decisions.md (AM1 to AM5 are the newest and win), briefs/common.md, implementation-plan.md, design-spec.md.
Reads of the long documents can be shortened by the tool output. Read them in line ranges with ptah_read_symbol (startLine, endLine).

AM4 changes the usual rules: the user wants a working dev instance soon, without review and test work.
- Do not write new spec files. Update an existing spec only when your change makes it wrong (counts, removed parts, new constructor inputs).
- Do not run Jest suites, except one focused run of an existing spec that you edited.
- Must pass for your projects: tsc (or `npx ngc --noEmit --project <lib>/tsconfig.lib.json` for a lib with templates) and eslint of your files.
  Run each through `node scripts/verify.mjs --exec --task <name> -- <command>`.
- Never commit, push, stash, build, or run nx or `npm run verify`. A Ptah Dev window of the user is open: do not stop it and do not touch `dist`.
- Three agents edit this worktree at the same time. Edit only your files. Ask the owner with SendMessage if you need a change in another part.
- Edits in files of PR 1974 and PR 1985 stay small: no move, no format change.
- The safety rules stay: C3, C4, C6 and AK6 of decisions.md. No token, code or address in logs. AM4 removes tests, not these checks.

## H: host (backend). Plan lines 977-1003 (B5b-2, B5c), sections 4.10, 5.1, 6 and 9
1. FIRST, in the first minutes: the 18 names and the push message in `libs/shared` (`rpc.types.ts`, messages). Then send R a message, because R compiles against them.
2. B5b-2: the lines under "Lines for the closed files" in reports/B5b-1.md (`bootstrap.ts`, `phase-4-handlers.ts`).
3. B5c complete, with Z3, AE1 (remove the temporary export), AK6 (window check in each handler) and AK4 n1 (send only the command of the platform).
   Count HOST_ONLY from the code as it is now. Types, maps, policy, manifest, handlers and host lists land together.

## S: Settings (frontend). briefs/B11.md without its "START ONLY" line and without its test points. Plan line 1072, section 8.1
With M3, AJ1 (Codex value for `PendingSettingsTab.drawer`, in core `app-state.service.ts`) and AJ3.
Also AJ2 (matrix link "Check Claude account" keeps the return record) and AL7: `min-h-6` on the Details summary of a CLI card. S owns `libs/frontend/chat/**` and `app-state.service.ts`.

## R: renderer pages (frontend). Plan lines 1044-1054, 1088-1098, 1116-1130, 1132-1143, sections 5, 7, 8
Order: B8b-2 (`GithubSetupService`, with AA3, AA4, AC3, AK3), B12b, B14b, Home (rest of B15), B16.
R owns `libs/frontend/onboarding/**`, the rest of `libs/frontend/core/**`, `app.config.ts`, `styles.css` (AL2 item 5 only) and the onboarding e2e files that the plan names.
- AM2 replaces the design of the Home folder row: only the current folder name and a "Change" link to `/onboarding/ready/project`. No select, Open folder, New folder or Review project.
  The Project step keeps open, new folder and switch of the folder, so no function is lost. "Analyze another project" on Home goes to the Project step also.
  On a host without the Get ready steps (VS Code, web), keep a way to select a folder: the present controls stay there.
- AK4: `review-target` of `clone-created` opens the clone form, never the create form. `get-cli` has no target in `GithubPageTarget`: use the closest design state and report it.
- Update the existing onboarding e2e files only where the old pages make them wrong. Do not run them.
- Report each visible text or state that the design does not cover.

Report: reports/integration-<H|S|R>.md, maximum 60 lines: files, deviations, open points, exact check results.
