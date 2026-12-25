# Code Logic Review, round 2: `TASK_2026_2596_5000` B14a-1 and B14a-2 after B14a-F1 and B14a-F2

Reviewed-Run: none kept
Reviewer family: Claude (subagent lane, Opus)

Scope: the 7 panels in `libs/frontend/onboarding/src/lib/project/` (component + spec each). Short names: GH = github-setup-panel, OP = operation-panel,
GA = git-access-panel, PC = project-choice-row, CL = clone-panel, CR = create-panel, DF = destination-field (all `.component.ts`).
Not reviewed (as the task says): S6 (host fix HF5), mounting (B14b), `lib/ready/`.

## Open defects

No Blocking, Serious or Moderate defect. Two Minor ones, both found by reading:

- **n1 (Minor, AH3 only partly met). "Do it myself" shows two commands.** GH:240-271 (`commands.posix` :241, `commands.powershell` :257). Sequence: GitHub CLI is ready and the user is signed out, the user opens
  "Do it myself". The host always sends `manualSignIn.posix` and `.powershell` (HOST github-readiness.ts:277-282, :370), so the panel shows both "POSIX shell" and
  "PowerShell". The prototype (prototype/index.html:396-397) shows one command, and the first review listed this difference. F1 fixed only the "also while
  waiting" half. Effect: the user has to pick the shell. Small fix: the host sends only the command for its platform (`terminalSignInCommand` already picks it), or
  the panel gets a platform input. This needs a host change, so it can wait for B14b/HF.
- **n2 (Minor). A created repository with a changed target does not say "Ptah will not create it again".** OP:637-669 (`changedView`). Sequence: create succeeds,
  `clone-created` starts, GitHub now has another case or name, and the runner ends it `target-changed` (HOST repository-operation-runner.ts:1471-1480,
  `remote.createdByPtah` stays true, :1175). The text is "<name> was created. The target changed to ... Nothing was copied." with Review the new target, Change
  repository, View on GitHub, Leave it for now. Each other created result (`createdView`, OP:671-689) ends with "Ptah will not create it again."; this one does not.
  Effect: a small difference in wording, with no false claim and no refused action. Fix: add the same sentence when `created` is true.

Note for B14b (not a defect in these panels): `review-target` comes from a `clone`, `clone-created` or (never reached) `create` operation. For `clone-created`, the
page must go to the clone form (CL `targetChanged`). It must not use CR, whose text "press Create again" would ask for a second repository.

## Earlier findings

| # | Status | Evidence (by reading, plus the spec run below) |
| --- | --- | --- |
| B1 | Fixed | GH `view` (:530-635): running work comes first, then `account()`, then a failed install only while `cli.state !== 'ready'`, then an ended sign-in only while the CLI is not proven missing or too old. After `network`/`failed`/`prompt-not-recognized`, "Sign in to GitHub" comes back (:741-757). `unsupported-platform` gets Check again. Spec "puts proven facts before the ended sign-in" (5 states x 17 readiness values) and "reports install failure ... until GitHub CLI is ready". Both fail with the old order, where the ended sign-in came before the account |
| S1 | Fixed | CR:203-216: `[selected]` on each option, a "Choose an owner" row when no owner matches, and `owner()` used for the select and the review line. `changeOwner` puts the select back to the draft. Spec covers 5 orders, the stale owner, and a refused change. These assert `select.value`, which the first review showed to fail with `[value]` |
| S2 | Fixed | OP `deferredView` (:585-620): an opened copy says "copied ... and opened". `inconclusive`, `foreign-helper`, `not-checked`, `checking` and `needs-setup` get Review and no Dismiss. A copy that is not open says "is copied to <path>. It is not open." with Open it and Dismiss. Specs list all 5 unsettled and 4 settled states |
| S3 | Fixed | OP `view` checks `remote.createdByPtah` (:484) before the create or clone failure views. `createdView` keeps "was created", View on GitHub and "will not create it again" for cancel, disk-full, target-exists and no-access. For target-exists there is no Open that folder and no Clone again without a path. Spec "keeps the proven remote" asserts that "Nothing was written" is absent |
| S4 | Fixed | OP `changedView`: new name and path, Review the new target, no Clone again and no Open that folder (spec for 3 kinds asserts that "already exists" is absent). CL input `targetChanged`: name, path, Clone label, and a new press (CL spec) |
| S5 | Fixed | OP `notCreatedView`: a create cancelled or refused before GitHub has it says "Ptah did not create" and the cause, and offers only Back to the form. Clone again needs `createdByPtah` and a path (`clonePath`), which matches the runner's checks (HOST runner:1108-1116). Spec asserts that "Clone" is absent for 6 cases |
| S6 | Not reviewed | Host fix HF5 (AH2). OP keeps View on GitHub for a namesake |
| M1 | Fixed | GH :580-607: when `installSupported` is false, the text says automatic installation is not available, and the only button is Check again (spec, missing and too old) |
| M2 | Fixed | `ptahButton [busy]` (blocks the click and keeps the focus; HOST-UI button-host.ts:47-63) on the actions the host refuses. Fields use `aria-disabled` + `readOnly`; radios and the select cancel the click or key. PC uses `aria-disabled` + a guard. Each panel has focus methods. A spec in each panel covers this |
| M3 | Fixed | CL `moreFailed`: rows and selection stay. One button for Load more and Try again keeps the focus (CL spec) |
| M4 | Fixed | CR submit button is always "Create <visibility> repository", also after an error (spec for both values) |
| M5 | Fixed | GH has one hidden region for the Git and CLI messages. OP has a region only when the copy is not opened; GA is projected only when it is opened. OP shows its empty-repository line only when access is not `empty`. Specs: 64 readiness rows assert one region, and "gives one announcement with the Git access panel inside" |
| M6 | Fixed | GH `manual` text depends on the CLI state and where it came from (spec for `ptah` and `user`) |
| M7 | Fixed | OP heading "Cloning/Creating <owner/name>", stages Check repository or Create on GitHub, then Clone and Open, and "Cancel cloning <name>" (spec) |
| m1 | Fixed | Accessible names carry the title, the repository or the list (specs in GH, OP, CL, CR, DF) |
| m2 | Fixed | CL `pastedChoice`: when the list has the pasted repository (case ignored), it shows only as its list row. `focusRepository` counts list rows only (2 specs) |
| m3 | Fixed | "N private in the loaded list" (AH4 list, for the user to decide) |
| m4 | Fixed | When signed in, Get Git is the primary button and there is no extra Check again (64 readiness rows assert buttons and the primary one) |
| Tests that passed without the behavior | Fixed | Enter/Retry rows replaced; readiness rows now assert buttons; deferred list includes `inconclusive`/`foreign-helper`; target-changed row asserts the new text; non-first owner and signed-in-with-ended-sign-in cases rendered |

AH3/AH5/AH6: the approved texts are back: detached copy, unsettled access, the declined second sentence, Stopping..., Try to stop again with the path, Save in
row, visibility only when known, and the Git question for github.com and gist.github.com "for this user". The exception is n1. `busy` and `refusal` are inputs
on all panels, and `open` is separate from `open-existing`.

## Limits

- Ran under the verify lock: `node scripts/verify.mjs --exec --task review-b14a-r2 -- npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand
  --coverage=false --runTestsByPath <7 project specs>`: 7 suites, 350 tests passed (277 + 73, as the reports say). `ptah_get_diagnostics` on the 7 components:
  no error in these files (13 errors elsewhere: live-voice, analyze spec, ready guard spec, shell store spec, shared and worker-protocol BigInt).
- "Each test fails without its fix" is checked by reading: each spec asserts the corrected text or action and the absence of the old one. I did not repeat the
  25 + 26 mutants that the reports describe. No probe spec was written.
- Not run: NGC, ESLint (the F1 report gives `max-lines` warnings for GH and OP), Electron, both themes, contrast, a real screen reader. GH and OP change `role`
  between `status` and `alert` on one element. Screen readers may handle this differently; only Electron and a screen reader can show it.
- Not checked: the host behavior beyond the lines named above, B14b wiring, and how the B14b store prevents a double submit.

Verdict: APPROVED
