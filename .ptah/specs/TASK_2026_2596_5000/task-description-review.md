# Document review: task-description.md and parity-inventory.md

| Field | Value |
| --- | --- |
| Author | Codex lane (CLI execution side) |
| Reviewer | document-review subagent, Claude Opus (Agent execution side), independent of the author |
| Reviewed revision | Revision 1, uncommitted files on `a75132396f` |
| sha256, revision 1 | `task-description.md` 0499c5b9…bab171, `parity-inventory.md` 7fee5088…5010ce |
| Completed revise rounds | 1 |
| Method | Read all four documents in full. Checked source and gh source only where a claim matters. No tests, builds, installers or gh commands ran. |

TD = `task-description.md`, PI = `parity-inventory.md`. Source paths are relative to the worktree root.

## Round history

| Round | Run | Files (sha256) | Result |
| --- | --- | --- | --- |
| 0 | dcdaab68-4e54-48d9-8b7e-7958d2185034 | TD 49a6f6ad…2eb1b9, PI df303333…02b2c0 | Revision requested: findings 1–5, notes 6–13 |
| 1 | 4d5a21fb-98e9-4f50-a05d-c21891f14088 | TD 0499c5b9…bab171, PI 7fee5088…5010ce | Approved: all 13 resolved, three minor wording notes |

# Round 1

Findings 1–5 are resolved and rulings R1–R7 are applied. Notes 6–13 were handled correctly. The edits add no parity loss and no unsupported constraint that would cause wrong work. Scope was the changed text, checked against `revision-1-report.md` and `decisions.md`.

## Status of round 0 findings

Line numbers are for revision 1.

| # | Status | Evidence |
| --- | --- | --- |
| 1 | Resolved (R1) | TD:177 allows the user code and URL for the active attempt and keeps the token ban. TD:101 and TD:223 prefer an in-app card. PI:57 keeps Codex sign-in and cites the code display |
| 2 | Resolved (R2) | TD:131 and TD:179 keep the bounded, filtered log behind a disclosure. Raw gh output stays banned. PI:51 is now **keep**, for setup and Settings, so PI:108 is true |
| 3 | Resolved (R3) | TD:81 requires fetch and push access after clone or create, consent before a credential change, existing helpers preserved, and one gh resolver shared with the PR reader. Agents and lanes can find gh. See note 14 |
| 4 | Resolved (R4) | TD:15 names the Accounts entry and "Back to setup" as new work. TD:50 holds restored requests until connected. PI:56 and PI:69 match, with tests for restore and return |
| 5 | Resolved (R5) | TD:83 reports the storage result, warns on plaintext and offers sign-out. The per-OS check is implementation acceptance. TD:87 no longer has the impossible ban |
| 6 | Resolved (R6) | TD:15, TD:143, PI:81. Hosts without `cliSetup` keep the manual guide |
| 7 | Resolved (R7) | TD:58 limits the first view and shows one stage at a time. TD:117 makes organization and description secondary. TD:32 and PI:35 show the warning on Project only after a choice |
| 8 | Resolved (R7) | TD:28 and PI:60: one Skip replaces Continue anyway |
| 9 | Resolved | TD:30: silent discard, a prompt only during a running clone or create |
| 10 | Resolved | TD:36 and TD:41–44: fields inside `ready`, explicit per-step progress, ordered rows. See note 16 |
| 11 | Resolved | PI:30 lists the Settings "Check Claude Code" caller |
| 12 | Resolved | TD:119: completion explains that worktrees need a first commit |
| 13 | Resolved | TD:66 and PI:104: explicit activation result and a separate destination picker |

## New notes from the edits, not blocking

**14. Minor. The push check needs limits (TD:81).** The user may have read-only access to a private repository, and a new empty repository has nothing to push. Design and architecture should read this as "credentials work, within the user's repository permission". The check must not write to the remote. A read-only result is information, not a failure, and must not block Continue.

**15. Minor. "Back to chat" is no longer named (TD:28).** The text now names only Home's Skip to chat. PI:36 keeps the Home breadcrumb that also dismisses setup (`shell/onboarding-shell.component.ts:146-148`), and the inventory is part of acceptance. Keep both controls.

**16. Minor. One migration sentence can be misread (TD:41).** The row says to resume the first unsettled step, and also to preserve the legacy landing. Read it as follows: a legacy record that landed on Home keeps landing on Home until the user records new per-step progress.

These notes can be carried into design and architecture. They need no further document round.

## Rulings and constraints, round 1

| Item | Decision |
| --- | --- |
| R1–R7 | All applied. No contradiction found |
| Clear the code and URL when the attempt ends (TD:177) | Accept. It also covers Codex, so check the existing sign-in state against it during implementation |
| Filter the installer log before transport (TD:179) | Accept, per R2 |
| Prompt on departure only during clone or create (TD:30) | Accept |
| Show no provider warning on the first Project view (TD:32) | Accept, per R7. The strip still shows connection status (TD:26) |

Parity deltas: none open. Missing items: none open. Unresolved items: none. No user decision is needed.

# Round 0 record

Kept as written. Line numbers in this part refer to revision 0. Status is in the round 1 table above.

## Summary

The step order, project step, duplicate removal and one-click install match the request and D1–D7. Source claims are accurate. Five findings need a revision before design, because following the text as written would cause wrong work. All five need only small text changes.

## Findings that need revision

**1. Serious. The device-code ban contradicts a feature the inventory keeps, and makes GitHub sign-in heavier.**
- TD:170 says no device code may cross into renderer state. TD:94 prefers showing the challenge "outside the renderer".
- The Codex sign-in on the same Connect page shows its code in the renderer today: `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts:99-103`, and `userCode` is in `libs/shared/src/lib/types/rpc/rpc-auth.types.ts:92`. PI:57 marks that feature **keep**.
- The code is a short-lived value that the user must read and type. No user request, decision or project rule asks for the ban.
- In-app display is feasible. Without a TTY, gh accepts `--web`, prints the code and URL to stderr and polls, without waiting for Enter ([flow.go](https://github.com/cli/cli/blob/trunk/internal/authflow/flow.go), [login.go](https://github.com/cli/cli/blob/trunk/pkg/cmd/auth/login/login.go)).
- Impact: design would draw a native dialog or terminal for GitHub, or an implementer would break Codex sign-in.
- Fix: allow the user code and verification URL in transient renderer state for the active attempt. Keep them out of logs, analytics, crash reports and storage. Keep the ban for tokens and credentials. Make the in-app card, as used for Codex, the preferred option at TD:94 and TD:214.

**2. Serious. The raw-output ban silently removes the shipped installer log.**
- TD:170 bans raw process output from renderer state, "including provider install details", and allows only structured facts.
- Today the guide shows installer output lines with expand: `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.ts:88-115`. The runner sends them in `CliInstallState.lines`: `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.ts:444-487`.
- PI:51 calls this a **move**, and PI:108 says no additional removal is proposed. Replacing the log with vetted messages is a removal, and it changes the shared Settings guide too.
- Impact: hidden parity loss, a rewrite of a working runner, and less help when an install fails.
- Fix: keep the bounded installer log behind the secondary disclosure for catalog installs. Apply the strict output rule to the new gh authentication and repository operations. If log removal is wanted, list it as **remove-proposed** for the user gate.

**3. Serious. A cloned private repository may not be able to pull or push afterwards.**
- `gh repo clone` supplies credentials for that one git command only and writes no git config ([client.go](https://github.com/cli/cli/blob/trunk/git/client.go)). Login configures the git credential helper only after an interactive prompt ([git_credential.go](https://github.com/cli/cli/blob/trunk/pkg/cmd/auth/shared/git_credential.go)). The candidate command at TD:94 in a non-interactive process therefore leaves git unconfigured.
- TD:92 also accepts a Ptah-private gh that other tools cannot find. The current PR reader spawns bare `gh` from PATH: `libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts:634-642`. Agents and lanes also use `gh` and `git`.
- Impact: the clone succeeds, then the first fetch or push asks for credentials or fails. PR status reports gh as unavailable although Ptah just installed it.
- Fix: add two outcomes to area 4. After sign-in, git over HTTPS to github.com works in the opened project, with consent before a global git config change and without overriding an existing helper. The installed gh is found by Ptah's PR reader, agents and lanes. The install runner already adds its folders to the process PATH (`cli-install-runner.ts:512-514`), so this needs no global PATH change.

**4. Moderate. The Settings handoff needs new work that the documents do not name.**
- TD:47 requires `area=providers` and `open=claude-accounts` to reach full Settings, open Accounts once, and return to the invoking step.
- Settings has no such entry today. `openSettingsTab(tab, providerId)` opens the setup wizard for a provider, not the Accounts drawer, and drops the request while disconnected: `libs/frontend/core/src/lib/services/app-state.service.ts:1678-1682`, `libs/frontend/chat/src/lib/settings/settings.component.ts:350-376`. Its only exit is "Back to chat": `settings.component.html:17-33`.
- TD:16 excludes a redesign of standalone Settings, so a designer can read the return control as out of scope. PI:56 and PI:69 describe it only as a move.
- Impact: D5 links open the wrong surface, or the user leaves setup and lands in chat.
- Fix: state in scope that Settings gains a Claude Accounts entry and a "Back to setup" control shown only when setup opened it. State that a restored link must wait for connection and not be dropped.

**5. Moderate. The secure-storage conditions cannot be met as written.**
- TD:80 forbids a silent credential downgrade. TD:94 requires secure storage to be demonstrated on each OS before a mechanism is selected.
- The document itself notes that gh falls back to plaintext. gh decides this during login, so Ptah can only learn it afterwards. The architecture phase runs on Linux and cannot demonstrate Windows and macOS.
- Impact: architecture is blocked, or Linux users without a keyring are pushed to a terminal.
- Fix: require Ptah to report the storage result after sign-in and offer sign-out. Move the per-OS proof to implementation verification, and record untested platforms.

## Notes, not blocking

**6. Moderate. Settings scope of the new lane Install is unclear.** TD:136 adds one-click install to a matrix that Settings also mounts (`libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.ts:108`). State that both surfaces get it in Electron, and that hosts without `cliSetup` keep the manual guide.

**7. Moderate. Nothing protects the simpler flow the user asked for.** Areas 3–6 list many states but do not say what shows first. Suggested rule: Project first shows the current folder and three choices. gh and Git checks, install and sign-in appear only after a GitHub choice, one stage at a time, with one primary action. Description and organization stay secondary.

**8. Minor. Duplicate exits on Connect.** TD:28 makes Skip always available and keeps "Continue anyway" as a second control with the same effect. Today only one of Continue or Continue anyway shows (`ready-connection-step.page.ts:134-156`). Ask for one skip control per state.

**9. Minor. Invented draft warning.** TD:30 says to explain discarded drafts before loss. This adds a prompt nobody requested. For an unconfirmed radio choice, discard silently as the page-scoped store does. Limit any prompt to a running clone or create.

**10. Minor. First-run table is ambiguous.** TD:41 and TD:43 separate "legacy" and "new" eligible records without saying how to tell them apart when both hold `connectionAt`. Say what a new-format eligible record with progress does. Also state that new fields go inside `ready`: the top-level schema is strict, so an older build would treat a new top-level key as unreadable (`first-run/onboarding-flag.service.ts:17-31`).

**11. Minor. Missing caller.** TD:47 refers to a caller map that the inventory does not contain. PI:30 cites only the app-state method. Its one caller, Settings "Check Claude Code" (`settings.component.html:289`, `settings.component.ts:306-308`), is not listed. It still works because Connect keeps its URL.

**12. Minor. Empty new repository.** A created repository has no commit. Features that need a commit, such as git worktrees, will not work until the first one. Consider an optional README choice, or say so on completion.

**13. Minor. Activation API reports no failure.** For architecture: `ElectronLayoutService.addFolderByPath` only logs failures and returns nothing (`electron-layout.service.ts:298-334`), so area 3 F1 needs an outcome result. TD:49 and PI:104 are right that `workspace:addFolder` activates at once and cannot serve as the destination picker (`workspace-rpc.handlers.ts:209-261`).

## Requirement trace

| Request or decision | Section | Result |
| --- | --- | --- |
| Enhance UI and UX | Areas 1, 7, 8, 10 | Covered, see 7 |
| GitHub CLI integration | Area 4 | Covered, see 1, 3, 5 |
| Clone a repository | Area 5 | Covered, see 3 |
| Create a repository (D3, D4) | Area 6 | Covered, private by default, public explicit |
| Folder as first or second step (D2) | Areas 1, 3 | Covered |
| No repeated Providers step (D5) | Areas 2, 8, PI removals | Covered, see 4 |
| Run the install for the user (D6) | Areas 7, 8 | Covered. One press on the collapsed card, manual help secondary |
| Skip each step (D7) | Areas 1, 2 | Covered, see 8 |
| Electron only, HOST_ONLY, expected absence | Area 9 N1, I2 | Covered |
| PR #1985, `lib/proposal/**` | Scope | Covered |
| Settings must not regress | Areas 2, 8, PI | Covered, see 2, 4, 6 |

Missing items: git access after clone and shared gh discovery (3), the Settings entry and return control (4).

## Feasibility checks

| Claim | Result |
| --- | --- |
| First-run migration, area 2 | Matches the guard, flag service, tracker and `ready-strip-state.ts:11-19`. See 10 |
| Deep links | "CLI precedence as today" is correct. `open=claude-accounts` alone is new behavior; today it needs `area=providers` (`ready-settings-step.page.ts:303-312`) |
| Lane table, area 8 | Correct against `cli-setup-catalog.ts` and `cli-orchestration-matrix.component.ts:57-109`. Five catalog entries, each with three OS installers. Copilot on Windows uses winget. OpenCode, Pi and Grok have no entry |
| One-click install | Feasible. The runner covers start, cancel, timeout, failed kill, re-detection and reattach. The handler accepts only a catalog provider ID |
| Partial-clone cleanup | Feasible if the host creates the child folder exclusively and clones into it |
| Ambiguous creation | Feasible: look up the repository before any new attempt |
| Per-user gh install | Realistic. Windows and macOS ship ZIP archives, Linux ships tar.gz. The integrity method is correctly left to architecture |
| Browser sign-in | Realistic on all three OSes from gh source. Not run |

External vendor package claims for OpenCode, Pi and Grok were not verified. The document already gates them behind verification.

## Parity check

More than ten rows were sampled for file and line accuracy: PI:25, 27, 30, 32, 49, 51, 56, 57, 69, 74–77, 81, 92, 93, 95, 96, 104, 131, 134 and 136. All pointed at the stated behavior. Sampled test references (Settings step 206, 235 and 271, Workspace 65 and 95, Electron 5–45) also matched.

Parity deltas: installer log (2), Codex device code (1), Settings "Check Claude Code" caller not listed (11). No other missing Get ready or Home capability was found.

## Proposed-constraint decisions

| Constraint | Decision |
| --- | --- |
| GitHub.com only, no Enterprise | Accept, tell the user |
| No automatic Git install | Accept |
| Never delete a remote repository automatically | Accept |
| Never clone into an existing folder, even if empty | Accept |
| No administrator escalation | Accept |
| Manual help only for OpenCode, Pi and Grok | Accept, tell the user |
| No device code in the renderer | Reject, finding 1 |
| No raw installer output in the renderer | Reject for catalog installs, finding 2 |
| Secure storage proven on every OS before selection | Reject as written, finding 5 |
| Warn before any draft is discarded | Reject as broad, note 9 |

## Unresolved items

- Findings 1–5 go back to the author. Notes 6–13 can be fixed in the same pass or carried into design and architecture.
- No finding needs a user decision, unless the author wants to remove the installer log.

Reviewed-Run: 4d5a21fb-98e9-4f50-a05d-c21891f14088
Verdict: APPROVED
