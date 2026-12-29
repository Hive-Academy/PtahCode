# B7b — Reviews and Machines phone layout

## Outcome

Implemented the permitted compact layout and touch-focus changes. Focused checks pass. Delivery remains partial pending coordinator visual verification, the known Reviews foundation focus fix, and the out-of-scope follow-ups below. No Tasks file was edited, no branch was merged, and no Git state-changing command was run.

## Changes

- `libs/frontend/review-runs-ui/src/lib/components/review-page-header.component.ts:25`: compact grid puts the title and publication state together, then all three actions, then the description and refresh timestamp. Both text lines and every action remain visible. With normal line heights and shared 44 px buttons, the intended header height is about 110 px; this is an estimate, not a rendered measurement. Desktop markup behavior is retained through compact-only utilities.
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts:52`: compact page padding is 12 px and the page gap is 8 px. Filter spacing shrinks at lines 135, 158 and 176 to leave more height for runs.
- `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts:32`: compact header stacks the title section and state pill. Line 43 labels the existing close control “Back to runs,” preserving its existing accessible name. Line 47 gives the title the full width, up to three lines and an unabridged accessible name. Repository metadata wraps at line 56. Existing landscape Back visibility is preserved.
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts:59`: raw inbox rows have a compact 44 px minimum target. Line 188 focuses the activated row before emitting open, including browsers where tapping a button does not focus it; the existing detail lifecycle can then return focus to that row.
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts:24`: verifies that focus reaches the tapped second row before the open event.
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.spec.ts:137`: verifies the visible Back label, touch/click close wiring, cleared selection and return focus to the opening run row.
- `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts:84`: compact 12 px padding, smaller gaps, long-word wrapping, single-column approval descriptions and wrapped approval arguments. Copy-command hosts can shrink. These scoped descendant utilities cover overview/session approvals without modifying their components. Line 88 gives the raw header Add machine button a 44 px minimum through its allowed parent; no shared directive sizing was duplicated.
- `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts:167`: compact detail container can shrink; readiness/session Back labels wrap at lines 180 and 202. Lines 409 and 414 move focus into those levels after rendering. Line 521 restores focus to Readiness check after Back; line 423 restores session Back focus to the machine heading (see limitation below).
- `libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.ts:161`: raw machine rows have compact 44 px minimum targets. Line 169 records the tapped row as the roving Tab stop before selecting, allowing the existing Back-to-list logic to return to that row even without browser click focus.
- `libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts:187`: tests that tapping a different row updates the sole Tab stop.
- `libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts:140`: compact host can shrink. Line 163 wraps long machine names, and line 216 sizes the raw Remove machine menu action to at least 44 px in compact. Existing landscape Back visibility remains intact.
- `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts:654`: verifies focus into readiness and back to its trigger; line 723 verifies focus into the session Back control.

Prettier reformatted the edited files, including previously compressed Reviews templates/specs. Only the named source files and their specs were edited, plus this required report and the required verification log.

## Verification

Output: `.ptah/tmp/b7b.log`. Commands ran sequentially from the worktree root.

1. `node scripts/verify.mjs --exec --task b7b -- npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts`
   - Exit 0: 3 suites, 46 tests passed. Repeated after the final header adjustment; same result.
2. `node scripts/verify.mjs --exec --task b7b -- npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts`
   - Exit 0: 2 suites, 40 tests passed.
   - The initial invocation also named nonexistent `libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.spec.ts` and exited 1. It also exposed an accidentally duplicated new assertion in a filtered-list test. Removed that duplicate and the nonexistent spec argument, then reran successfully. These were lane verification mistakes, not attributed to existing code.
3. `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json` — exit 0, no output.
4. `npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json` — exit 0, no output.
5. `npx eslint <changed files listed below>` — exit 0, zero errors and 36 warnings (accessibility modifiers, file length and a non-null assertion). This is not a warning-free result.
6. `npx prettier --write <changed files listed below>` — exit 0.
7. `npx prettier --check <changed files listed below>` — exit 0, all matched files formatted.

The exact changed-file argument list for commands 5–7:

```text
libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts
libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts
libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts
libs/frontend/review-runs-ui/src/lib/components/review-page-header.component.ts
libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts
libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.ts
libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts
libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts
libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.spec.ts
libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts
libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts
```

The required preliminary `ptah_get_diagnostics` call scoped to these files reported no diagnostics in requested files, but 38 errors in other files (including target/library incompatibilities and index-signature accesses). Its tool result has no process exit code. It is not reported as a clean check or asserted to be baseline-proven. The two explicit project compiler commands above both passed.

`ptah_get_dependents` remained in background-building status on retries; reverse-dependency coverage was unavailable. Direct imports and targeted source reads were inspected. No workspace-wide check, build, serve, e2e, CI or rendered visual check was run.

## Decisions and scope

- Read the B7b brief, Tasks fix report, approved design sections and breakpoint implementation. Both required skills were available locally and loaded: `plugins/ptah-core/skills/ui-ux-designer/SKILL.md` and `plugins/ptah-angular/skills/angular-frontend-patterns/SKILL.md`. No required skill was missing.
- CSS owns compact geometry. No new breakpoint condition or persisted layout state was added. Existing Machines focus condition includes compact landscape; existing Back visibility overrides are retained.
- `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts:135` remains width-only here. Per the user's explicit instruction, the coordinator must integrate the already-corrected foundation commit `31af34f7a0`; this lane neither duplicated that fix nor merged anything.
- `libs/frontend/review-runs-ui/src/lib/components/review-pane-tier.ts:13` only controls leading-pane presence at 1800 px and list width. Compact cannot reach 1800 px under the supplied breakpoint definition, so it does not need another one-pane condition.
- `libs/frontend/machines-ui/src/lib/components/machines-view/machines-page-header.component.ts` is outside the write set. Its single raw button is sized through the permitted parent selector.
- Existing fingerprint/command rendering already uses break-all: `libs/frontend/machines-ui/src/lib/components/copy-command/copy-command.component.ts:30` and `libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.ts:177`. The page adds shrinking/wrapping support; full long-content visibility still needs visual proof.
- Existing lens table becomes stacked rows below its 56 rem container threshold: `libs/frontend/review-runs-ui/src/lib/components/detail/review-lens-table.component.ts:39`. No table reconstruction or unrelated component edit was needed.

## Remaining work outside the write set

These are source findings, not claims of visually reproduced failures at 390 px.

- Session Back currently focuses the machine heading, not the exact originating session row: `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts:423`. The remounted rows in `libs/frontend/machines-ui/src/lib/components/remote-session-list/remote-session-list.component.ts:243` expose only a common test ID and a time-dependent accessible label, not a stable session ID. Add a stable row identity there and use it to restore the originating row. That component is outside this lane's write set.
- `libs/frontend/review-runs-ui/src/lib/components/review-findings-table.component.ts:62`: the older findings table scrolls horizontally but lacks `data-guard-scroll-x`; its raw sort buttons at lines 65–69 have no compact 44 px minimum. This component is outside scope (the current detail imports the findings panel instead).
- `libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-notes.component.ts:38`: a truncated reason's full version is exposed through title text, which is not reliably discoverable on touch. A visible expand/copy affordance would require an out-of-scope edit.
- `libs/frontend/machines-ui/src/lib/components/remote-session-view/remote-session-view.component.ts:105` and line 111: session title and workspace metadata truncate without an explicit full accessible name/title binding. Long titles/paths need a compact wrapping or disclosure treatment in that component.
- `libs/frontend/machines-ui/src/lib/components/remote-session-list/remote-session-list.component.ts:251`: title shares one nonwrapping row with a nonshrinking provider/age segment at line 256. At phone width this can leave very little readable title; its accessible row name retains the text. Assess stacking in the component's own lane.

## Visual checks still needed

Coordinator must run the approved Electron visual review in both themes, plus the paired browser touch path as appropriate. CLI checks do not prove these acceptance criteria.

- At 390 × 844: Reviews header at most about 110 px, all actions and both text lines visible, filters and at least three ordinary runs visible. Repeat with paused/resume, timestamp, populated/loading/error states.
- At 360 px and 200% text zoom: no page overflow, controls at least 44 × 44, wrapping does not hide controls. Header may grow for accessibility; do not impose a clipping height.
- At 390 × 844 and 844 × 390: exactly one inbox pane; visible Back for Reviews, machine detail, readiness and session. Verify focus into detail and back to the correct run/machine row after integrating foundation.
- Open a long PR title: full-width title, up to three visible lines, state pill below. Exercise rerun and settings actions.
- Long approval tool/session names and multiline arguments: stacked labels, complete readable arguments and Copy/Allow/Deny controls; no right-edge clipping. Long pairing fingerprints and cleanup commands must remain readable and copyable.
- Verify header Add machine and Remove machine menu targets are at least 44 px; all nested Back labels fit long machine names.
- Compare 1280 × 800 desktop before/after in both themes; confirm unchanged desktop geometry and 768–1023 px medium behavior except the required compact landscape case.
- No screenshot or rendered measurement is claimed by this report. Shared inbox padding and shared directive touch sizing remain foundation/parallel dependencies.

## Clarifications Needed

None. Remaining items are coordinator integration/verification or require a wider write set, not a user product decision.
