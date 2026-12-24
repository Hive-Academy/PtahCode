# Code Logic Review, renderer (B8a, B9, B10, B12a, B13) — `TASK_2026_2596_5000`

Path prefixes: `CORE/` = `libs/frontend/core/src/lib/`, `SET/` = `libs/frontend/chat/src/lib/settings/`, `ONB/` = `libs/frontend/onboarding/src/lib/`.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 5/10 |
| Assessment | NEEDS_REVISION |
| Blocking issues | 0 |
| Serious issues | 7 |
| Moderate issues | 3 |
| Minor issues | 5 |
| Failure modes found | 15 |

The flag, landing rules, step order and link resolver are sound. The defects are in the Connect page and in the states of one install run after a failure, after an overlap, or after the user moved on. No data loss was found. Skip always gives a way forward, so nothing is Blocking.

Specs run (all pass, 153 tests): action, guide, strip and matrix specs of `chat` (67); page, panel, flag, derive and progress-store specs of `onboarding` (86). None of them covers a Serious finding below.

## Serious issues

### S1. Antigravity can never use Continue

- File: `ONB/ready/ready-connection-step.page.ts:142-149`. Old rule: `git show HEAD:` of the same file, line 177.
- Cause: the old `chosenReady` was `state === 'ready' || authenticationCheckedOnOpen === true`. The new one is `liveState() === 'Ready'`. The host always reports Antigravity as `authenticated: false, authenticationCheckedOnOpen: true` (`provider-session-auth-status.ts:68-82`), which `provider-readiness.derive.ts:177` maps to `unverified`, so to "Not verified".
- Sequence: save Antigravity as main connection, install it, sign in, press Check again. The result is "Not verified" each time.
- Impact: Continue never appears. The reason says "Antigravity is not ready yet." Only Skip works, so Connect is recorded as Skipped and never as Done. This is a removed capability. The parity inventory does not list it as an approved removal.
- Test gap: "shows Antigravity as unverified when sign-in is deferred to ACP" keeps Claude as the chosen connection, so it does not test Continue.
- Fix: `!changed() && (liveState() === 'Ready' || (liveState() === 'Not verified' && readiness?.authenticationCheckedOnOpen === true))`. Keep the strip word. Add a spec with Antigravity as the chosen connection.

### S2. A failed kill locks the provider until Ptah restarts

- File: `SET/providers/cli-setup/cli-setup-action.component.ts:300-318, 336`; `ONB/ready/ready-connection-step.page.ts:118`; `ONB/ready/provider-panel.component.ts:425, 436`.
- Cause: the host keeps the last state until the app exits. `kill-failed` is final and never changes, also after the installer closes. The host itself accepts a new install as soon as that process closes (`unkilled.delete`, `cli-install-runner.ts:424`).
- Sequence A: Cancel, the kill fails, the user closes the installer as told, presses Check again, and the tool is not installed. The row shows only Check again, with no Retry or Install, for the rest of the app run. The old guide kept its Install button.
- Sequence B: same start, but the installer had finished. Check again gives "Ready" on the row, but `liveState` tests `kill-failed` before readiness. The strip says "Check install", Continue stays hidden with "is not ready yet.", and Details shows "Not known".
- Related: Check again only re-detects. It never calls `refreshState` for the run. A missed final push after an unconfirmed stop therefore leaves "May still be running" while the view stays mounted.
- Fix: in `liveState` and in the panel, let `ready` win over a finished `kill-failed` run. Make Check again call `refreshState(id)` and then re-detect. After a completed check that still finds the tool missing, offer Retry. This is safe, because the host answers `already-running` while the old process lives.

### S3. The re-check after an install is lost when another check runs

- File: action `:456-462`; page `:217`; `SET/ptah-ai/lanes-add-more-strip.component.ts:336-342`; `SET/ptah-ai/cli-orchestration-matrix.component.ts:679`.
- Cause: the run is marked as checked (`recheckedRuns`, `checkedRuns`) before the parent accepts the check. The parent returns early if a check is already running.
- Sequence on Connect: install Claude Code and Codex together. Claude finishes and its detection runs. Codex finishes during that time. Its only event is dropped at page `:217`, and the Claude check does not read Codex.
- Result: Codex shows the chip "Not installed" and the text "Codex is installed.", with no button on the row (`:318` returns null for `succeeded`). If it is the main connection, Continue is hidden. The way out is Check again inside Details, or Check all.
- The same sequence with two lane cards drops the event at matrix `:679`.
- The null control also has a second effect: if the user removes the tool later in the same app run, Install does not come back.
- Fix: queue one follow-up check per provider when a check runs, or mark the run only after an accepted check. For `succeeded` with phase `missing`, show Check again instead of nothing.

### S4. A finished lane install takes focus from the user

- File: `SET/ptah-ai/cli-orchestration-matrix.component.ts:705-714, 905-919`; trigger in `lanes-add-more-strip.component.ts:323-333`.
- Cause: the `afterInstall` path opens the row and focuses Test without a check of the active element. `keepFocusAfterFailedRead` in the same file has that check.
- Sequence A: start a lane install, which takes minutes, then edit another lane or type in a popover. When the install ends, a row opens and focus jumps to Test.
- Sequence B: install Codex on Connect and continue to CLI tools with an older lane snapshot. The strip effect sees the finished run on mount, detects, and moves focus from the page heading to Test.
- Impact: lost typing, and a key press can start a Test. It breaks design-spec.md:393, "A background change moves focus only from the control that started it".
- Fix: move focus only if the active element is `body`, or was inside the action of that card when the run ended. In every other case, only announce the result. Do not focus for a run that was already finished at mount.

### S5. A saved connection outside the list is shown as a read error

- File: `ONB/ready/ready-connection-step.page.ts:113-116, 150-156`. Compare `ONB/ready/ready-strip.component.ts`, which shows "Set in Providers" with a neutral marker.
- Cause: `provider` is null for `selection.kind === 'other'`, and each null provider that is not loading becomes "Could not read".
- Sequence: a user with an Anthropic API key or OpenRouter as main connection opens setup.
- Result: the strip says "Anthropic API key: Could not read" with a warning icon, although the value was read and works. Continue is missing and the reason text is empty. The next page still shows "Set in Providers" for the same connection.
- Fix: handle `other` separately. Use a neutral word (the design word list has none, so take "Set in Providers" from the present strip) and give a reason text. Keep "Could not read" for `unreadable` and `not-confirmed`. Whether `other` may Continue is a product choice; the old page also offered no plain Continue there.

### S6. One failed capability probe removes Sign in

- File: `CORE/services/cli-setup.service.ts:130-137, 215-235`; `cli-setup-action.component.ts:471`; `provider-panel.component.ts:174-190`.
- Cause: the constructor effect probes once. Nothing retries after a failure. Only `ngOnInit` of an action in phase `missing` reads again. Plan 8.3 requires "retry after failed reads".
- Sequence: the first `agent:getCliInstallState` fails or exceeds 15 s during a slow start, and all tools are installed but signed out. `available` stays false for the session.
- Result: the rows say "Needs sign-in" and have no button. Codex loses its in-app sign-in too, although that uses `CodexSignInService` and does not need `cliSetup`. The old panel showed the Codex sign-in block without this gate.
- Test gap: "keeps Install unavailable for a missing method and retries on refresh" calls `refreshState` by hand, so it does not show that a retry happens.
- Fix: retry the probe with a small bounded backoff while connected, and call `refreshState` in `ngOnInit` for each phase. Do not gate the in-app Codex button on `service.available`.

### S7. Cancel and the end of an install drop keyboard focus

- File: `cli-setup-action.component.ts:312-318` (control becomes null), `provider-panel.component.ts:540-565`.
- Sequence A: press Cancel with the keyboard. The control becomes null while "Stopping", so the focused button leaves the DOM. Install comes back later as a new button without focus.
- Sequence B: press Install and wait. Focus is on the button, now Cancel. At success the button is removed. `restoreFocus` acts only after a manual Check again, so focus stays on `body`.
- Impact: the keyboard position is lost after each install or cancel on Connect. design-spec.md:386-391 requires "Sign in, Retry, Continue if saved and ready, else the radio", and "the restored action" for Cancel. No spec covers this.
- Fix: remember that the action owned the focus when the control disappears. After the next settled state, focus the first available target from that list, only if the active element is `body`.

## Moderate and minor issues

### M1 (Moderate). The full guide has a dead Cancel after one failed cancel

`cli-setup-action.component.ts:152-162, 495-506`. If the cancel request fails or takes longer than 15 s while the run continues, `CliInstallStopStore` holds `unconfirmed`. The full guide still shows Cancel, but each later press returns at `:499` without an effect or a message. Before this change the user could press it again. The accept line says "`full` mode is as today". Fix: in `legacy()` mode, block only while the state is `stopping`.

### M2 (Moderate). The lane proxy and the split refusal state (open note in decisions.md)

`lanes-add-more-strip.component.ts:37-74, 98`.

- The proxy is complete today: it has each member that the action and the guide use. The note is still correct. `useFactory` returns `any`, so a new method that the action uses compiles and then fails at runtime, only in the lanes.
- It also gives a wrong state. A `no-installer` answer on Connect (Windows Copilot without winget) stays local to that action, shows Retry, and is lost on remount. The lanes then offer Install again. The B10 ruling says that Install is hidden for the app run.
- Judgement: replace it. Record the refusal in the shared root store beside the stop state. `CliSetupActionComponent.install()` writes it, `canInstall` reads it, and the strip reads the same store for its Guide-only text. Delete the proxy, the provider and `LaneInstallerAvailability`. An output such as `refused` can carry the focus move to Guide.

### M3 (Moderate). A caller outside the diff reads `available` once

`SET/providers/provider-setup-wizard.component.ts:1840`: `cliSetupAvailable = inject(CliSetupService).available`. This was a constant and is now a value that changes. If the wizard is created before the probe settles, or after a failed probe, the field stays false. When the capability is proven later, the signed-out step shows both "Sign in" and the fallback "Open login" (`:872`). Fix: use a `computed` and call it in the template.

### Minor

- N1. Cancel in a lane card runs the after-install detection, which ends with the toast "Still not found. Check the step above, then try again." (action `:456-462`, matrix `:721-727`). That is not a correct answer to a cancel.
- N2. `installStatusText` puts a local start failure before the run state (action `:394`). Example: the start reply times out, but the run starts and ends as cancelled. The row then says "Install for me is not available right now."
- N3. `connection-choice.component.ts:202-203` still says "Press Re-check". That button no longer exists; it is now the icon "Check all".
- N4. After a disconnect and reconnect, only `claude-cli` is read again (`cli-setup.service.ts:135`). An old `running` snapshot of another provider stays until its action mounts again.
- N5. `apps/ptah-electron-e2e/src/specs/onboarding/onboarding.spec.ts:26` clicks `ready-continue-anyway`, which B13 removed. B16 owns that file. The scenario fails if it runs before B16.

## Coordinator edits (W4 and the chip and strip edit)

- The place and the key are correct: root scope, by run ID. A new run does not inherit an old state. The chip and `liveState` use the state only for a `running` run, so a late `cancelled` or `failed` push wins. `settings-embed.ts` exports the same class, so there is one store.
- The page spec proves Stopping and Check install in two views and after a return. It would fail without the store.
- Two gaps: the effect on the full guide (M1), and no way out of the uncertain state through Check again (S2).

## Five logic questions

1. **Silent failure.** A dropped re-check (S3) and a failed probe (S6) leave a row with no button and no error.
2. **Unexpected behaviour from a user action.** Working in the lanes during an install (S4), Cancel by keyboard (S7), a second Cancel in the wizard (M1).
3. **Wrong answer from input.** Saved connection `other` (S5), deferred sign-in (S1).
4. **Dependency failure.** Kill failure (S2), probe failure (S6), lost cancel reply (M1).
5. **Missing from the requirements.** Two installs that end together; how to leave the uncertain state; whether an `other` connection may Continue.

## Data flow of one install

1. Press Install, `CliSetupService.install`, host reply or push: OK. A double press is blocked by `starting`.
2. Snapshot in the root service, shared by Connect, lanes and wizard: OK.
3. Cancel, stop store, host answer: OK, except the paths after an unconfirmed stop (S2, M1).
4. Final state, automatic re-check: can be lost (S3).
5. Detection, row state, strip, Continue: wrong for S1, S2 sequence B and S5.
6. Focus: S4, S7.
7. Continue, `goToStep`, credit only after landing: OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| B8a link resolver, pending request, settings return | COMPLETE | Settings side is B11 |
| B8a `available` | PARTIAL | No retry after a failed read (S6), wizard caller (M3) |
| B9 split, IDs, cancel by run, clipboard denial | PARTIAL | `full` is not as today (M1) |
| B10 Install map, Codex version rule, true empty state | PARTIAL | S3, S4, M2 |
| B12a flag, landing, downgrade, one Next, `goToStep` | COMPLETE | None found |
| B13 Connect | PARTIAL | S1, S2, S3, S5, S7 |

## Edge cases

| Case | Handled | How or concern |
| --- | --- | --- |
| Old record without `steps` | YES | Legacy landing rules are kept |
| Record read and written by an older Ptah | YES | `steps` is inside `ready`; the old schema drops only that part |
| One bad step or bad `steps` | YES | Each step is parsed separately |
| Storage write fails | YES | The change stays in memory and is applied at the next write |
| Remote client with `isElectron: true` | YES | `localConnection` excludes it; no Install, no probe |
| Failed or replaced navigation | YES | No credit; Retry; cleared when a page opens |
| Project step before B16 | YES | `goToStep` refuses a step outside `READY_STEP_ORDER` |
| New Connect page with the old CLI page and Home | YES | `?area=cli` opens the CLI tab; old and new strips both read `settingsAt` |
| Two installs that end together | NO | S3 |

## Not checked

- No rendered app, no visual check, no e2e, no Angular template compile, no lint. The findings come from the code. I did not reproduce them in a running window.
- Backend changes, except the committed install runner and the auth status source that S1, S2 and M1 use.
- Settings side of the drawer and return request (B11), and the B14 to B16 parts.
- Styles, contrast and the exact design layout.
- The specs `ready-step-frame`, `setup-strip`, `ready-steps`, the banner, the shell, the guard and `core` were not run. I read the related source.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for S1 to S5, M1 and M3. MEDIUM for how often S6 occurs.
- Top risk: Connect hides Continue or the row action in states where the provider is usable (S1, S2, S3).

**REVISE — Blocking 0, Serious 7, Moderate 3, Minor 5**
