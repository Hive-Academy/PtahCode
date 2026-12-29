# Code Logic Review — `TASK_2026_2596_5000` batch B14a

Reviewed-Run: 9c695b96-a7ee-4343-ba60-21f435ac5d6a (panels: project-choice-row, github-setup-panel, operation-panel, git-access-panel)
Reviewed-Run: c5ff5c9c-4922-4e62-9a2e-3c04650cf9a6 (panels: destination-field, clone-panel, create-panel)

Score 4/10. NEEDS_REVISION. 1 Blocking, 6 Serious, 7 Moderate, 4 Minor. Paths are under `libs/frontend/onboarding/src/lib/project/`; `HOST` is `libs/backend/cli-agent-runtime/src/lib/github-cli/`.
Short names: GH = github-setup-panel.component.ts, OP = operation-panel.component.ts, CR = create-panel.component.ts, CL = clone-panel.component.ts.

## Blocking

**B1. An old failed sign-in or install hides the fresh state, with no way out.** GH:423-427.
- Reach: sign-in ends `network`, `failed` or `prompt-not-recognized`. Or an install fails, the user installs `gh` by hand and presses Check again.
- Effect: the host keeps `lastSignIn` / `lastInstall` on a new check (HOST github-setup.service.ts; cleared only by a new start, sign-out or reload). Sign-in case: only "Check again", which never changes the view, and no Sign in button. A signed-in user still reads "Ptah could not check GitHub". Install case: "The download failed." with Retry although `cli.state` is `ready`. `unsupported-platform` has no action for this view.
- Fix: ignore a terminal state that readiness overrides (signed-in, CLI ready); offer Sign in again after `network`/`failed`/`prompt-not-recognized`.

## Serious

**S1. Owner select shows the wrong owner.** CR:176. `[value]` is set before the `@for` options exist and is not set again.
- Reach: the panel is created again with an organization in the draft (Back to the form, return to the view), or owners load late.
- Effect: the select shows the personal account; draft, review line and create use the organization. Proven for both orders. Fix: `[selected]` on each option.

**S2. "Copied, not open" for a repository that is open.** OP:251-258.
- Reach: deferred result with `opened: true` and access `verified`, `read-only`, `empty`, `declined`, `inconclusive` or `foreign-helper`.
- Effect: false claim. `inconclusive` and `foreign-helper` are also unsettled access, but get Dismiss (OP:242-244). A detached copy that is not open gets "Review" where the design says "Open it", without the approved sentence.

**S3. A proven remote is lost in cancel, disk-full and target-exists.** OP:287, OP:302, OP:325 run before OP:332.
- Reach: create succeeds on GitHub, then the user cancels, the disk fills or the folder appears.
- Effect: "Nothing was written" / "Ptah did not change" with no word that the repository exists; no View on GitHub, no "will not create it again". "Open that folder" may replace the remote actions.

**S4. "That folder already exists" for `target-changed`.** OP:302-313.
- Reach: paste `Owner/name` with a case that differs from GitHub. HOST repository-operation-runner.ts:1349-1358 compares with case and ends the operation `failed`.
- Effect: false claim; "Open that folder" has no checkout; the new name and path (`failure.repository`, `failure.childPath`) are not shown. CL has no input for a changed target.

**S5. Actions and texts that are wrong for a create, and actions the host refuses.** OP:297-301, OP:334-343.
- A create cancelled before GitHub has it offers "Clone again". `clone-created` without `remote` is refused (HOST runner:1112).
- A create that fails with `name-taken`, `create-rejected`, `owner-denied`, `visibility-forbidden` or `network` shows "Clone from GitHub / The copy failed. Check the repository...". No copy ran.

**S6. "View on GitHub" does nothing for a namesake.** OP:360-368.
- Reach: Check GitHub finds a repository that Ptah cannot prove. The host sets `remote = undefined` (HOST runner:558, 657) and `openPage` then returns `opened: false` (HOST github-setup.service.ts:1129-1136).
- Effect: the one action that the text asks for is dead. The panel follows the design; the fix is in the host (keep the URL) or in B14b.

## Moderate

- M1. `gh` missing or too old with `installSupported: false` says "Ptah installs it for your user only" / "Ptah can add a newer copy" and shows no button (GH:435-453). Proven for missing.
- M2. Focus is lost. `[disabled]` on the choice row (:28), both forms (CL:47-198, CR:61-252) and Load more (CL:177). Buttons vanish on Cancel, Open it and Allow. Only CL, CR and destination-field have focus methods.
- M3. A failed "Load more" (`listState: 'failed'`) hides all loaded rows and the selected radio, but Clone stays (CL:93).
- M4. `retry` turns "Create public repository" into "Retry" (CR:254), so the button no longer names the visibility.
- M5. Two announcements: check-failed Git plus check-failed CLI gives two alerts (GH:68, 97); empty repository gives the same `role=status` text in the operation panel and in the Git panel inside it; signed-in status plus storage alert (GH:137).
- M6. "Install GitHub CLI yourself..." also shows when `gh` is installed, or is Ptah's own copy (GH:193).
- M7. Running work does not show the approved stages (Check repository / Create on GitHub, Clone, Open) or "Cloning <name>"; only one word (OP:213-224).

## Minor

- m1. Two instances give equal names: "Change folder", "Try again", "Load more", "More options", "Clone".
- m2. A pasted repository that is also listed gives two checked radios in one group; `focusRepository(index)` then counts one too many.
- m3. "N private" counts loaded pages only (CL:217).
- m4. Signed in with Git missing: the primary button is "Check again", not "Get Git". Signed in also has an extra "Check again".

## Texts and controls that differ from the design

| Where | Design / prototype | Lane |
| --- | --- | --- |
| Detached copy | "<owner/name> is copied to <path>. It is not open." Open it, Dismiss | "Last operation" / "Copied, not open. The files are there." Review, Dismiss |
| Unsettled access, deferred | "<owner/name> in <path>: Git access is not settled." Review | Heading "Git access is not settled" / "Review the Git access question for this repository." |
| Git question | "...Git settings for github.com and keeps other credential helpers." | "...for github.com and gist.github.com for this user and keeps..." |
| Declined | "Git settings were not changed. To set it up yourself:" | second sentence missing |
| Running | "Cloning <name>", stage list; cancel name "Cancel cloning <name>" | "Clone from GitHub", one stage; "Cancel for <name>" |
| Stopping | "Stopping..." | heading "Stopping..." plus "Stopping the operation..." |
| Stop fails | "Try to stop again"; path where work may run | "Retry stop" |
| Created, copy failed | "<name> was created (<visibility>)..." and a Save in row | no visibility (not in the snapshot), no Save in row |
| Signed in | no Check again | "Check again" |
| Do it myself | shown for browser failure, not for plain waiting; one command | also while waiting; POSIX and PowerShell both |

## States the design does not cover (text chosen by the lane)

| State | Text |
| --- | --- |
| Before Sign in (storage) | "GitHub CLI will save your sign-in in your system credential store." / "...in a plain text file. Continue only if you accept this." / "GitHub CLI saves your sign-in in your system credential store when available. Otherwise it may save it in a plain text file. Continue only if you accept this." |
| Git check failed | "Ptah could not check Git. Opening a folder works without it." |
| Install steps | "Stopping GitHub CLI installation..." / "Ptah could not stop it. Work may still be running." Retry stop |
| Install errors | "The download failed." / "GitHub CLI could not be extracted." / "Installation was blocked by a system policy." / "The network interrupted the download." / "GitHub CLI was installed but not found." / "Automatic installation is not available on this computer." |
| Sign-in steps | "Starting GitHub sign-in..." / "Verifying GitHub sign-in..." / "Stopping GitHub sign-in..." |
| Manual block | "Install GitHub CLI yourself, then sign in with the executable shown here." / "Check again to get the sign-in command for your GitHub CLI." |
| Opening, opened | "Opening folder" / "Opening <path>..." ; "The folder is open." |
| Deferred, other result | "Review this result before you try again." |
| Other failure | "The copy failed. Check the repository and choose another place before trying again." |
| Cancelled, files kept | "The copy was not completed." |
| Access not checked | "Git access is not settled." Check again |
| Target changed (create) | "The target changed to <owner/name> in <path>. Review it, then press Create again." |
| Panel title default | "GitHub setup" |

## Interface for B14b: missing data

- No `busy` input on the setup, operation or Git panels, although `GithubSetupState.busy` exists. Install, Sign in, Sign out and Clone again stay enabled and can be refused.
- No input for a refused request (sign-in, sign-out, check GitHub, open page, show folder).
- No focus method on the choice, setup, operation and Git panels.
- `'open'` means both "open the copy" and "Open that folder"; the page must branch on `failure.code`.
- `signInStorage` has no source in the host types, so it is always `unknown` before sign-in.
- `focusFirstError()` must be called after the error inputs are rendered.

## Five questions, short

1. Silent failure: S6, S1. 2. Unexpected action: S4, S5, B1. 3. Wrong answer from data: S2, S3. 4. Dependency failure: B1, M3. 5. Not in the requirements: stale terminal states, refused requests.

## Safety and style checks

- Good: private default (CR:262-267); click, Enter and Retry use one `submitted` output; no auto submit on a changed target; an unconfirmed create offers no retry before the check; `foreign-helper` shows no command; radios have arrow keys.
- Double submit before `busy` arrives depends on the B14b store. Not proven here.
- H1 sizes, theme tokens, no new glass CSS and reduced motion: no defect found in the source.

## Tests that pass without the named behaviour

- "one submit ... Enter" dispatches a synthetic `submit` event, not a key press. "Retry" never asserts the Retry label or any retry rule.
- The 64 readiness cases assert messages only, not buttons, so M1 and m4 pass.
- "does not dismiss deferred unresolved Git access" leaves out `inconclusive` and `foreign-helper` (S2).
- The `target-changed` operation row asserts the false "did not change" text (S4).
- No test renders a draft with a non-first owner (S1) or a terminal sign-in with a signed-in account (B1).

## Run and not proven

- Ran under the verify lock: the 7 project specs plus a temporary `zz-review-b14a.spec.ts` (195 passed), then the probe alone. The probe showed B1, S1-S5 and M1 output. The temporary spec is deleted. S6 and M2-M7 come from source reading.
- Not run: tsc, NGC, lint, a real browser, themes, contrast, screen reader. S1 is proven in jsdom only.

Verdict: REVISE
