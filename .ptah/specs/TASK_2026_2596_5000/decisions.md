# Decisions - TASK_2026_2596_5000

| # | Decision | Evidence | Decided by |
| - | -------- | -------- | ---------- |
| D1 | FEATURE, Full depth | More than 5 files, new RPC and redesigned surface | orchestrator |
| D2 | Step order: Connect, Project, CLI tools, Choose a path | The user allows the folder step first or second "after our provider installation" | orchestrator, within the user's options |
| D3 | The Project step offers: open a folder, clone from GitHub, create a repository | User request | user |
| D4 | A new GitHub repository is private by default; public needs an explicit choice | Safe default; publishing is hard to undo | orchestrator |
| D5 | The embedded Providers tab leaves the setup flow. The full page stays in Settings. Deep links that used the tab (`area=providers`, `open=claude-accounts`) must still reach a working target | The user reports the step as a repeat | user complaint; interpretation by orchestrator, reported to the user |
| D6 | One Install button is the main action. Manual commands and docs stay available behind a secondary disclosure | User request; the manual path is the fallback when an installer fails | user |
| D7 | Each step can be skipped | Current behavior (`ready.skippedAt`) | orchestrator |

## Gate 0.1 routing (route db0bc37b-71f4-4019-a747-41724688c404)

| Phase | Tool | Executor | Confidence | Decided by | Warnings |
| ----- | ---- | -------- | ---------- | ---------- | -------- |
| plan | ptah_agent_spawn | codex gpt-6.3-astra | medium | limit | model-proposal-rejected |
| plan-review | Agent | document-review opus | low | tie-break | tie-break, model-proposal-rejected |
| design | Agent | design sonnet | low | policy-override | cold-evidence, policy-override |
| design-review | ptah_agent_spawn | codex gpt-6.3-astra | high | evidence | none |
| architecture | ptah_agent_spawn | codex gpt-6.3-astra | medium | model-choice | none |
| architecture-review | Agent | document-review opus | low | tie-break | tie-break, model-proposal-rejected |

## Gate 1 rulings on task-description-review.md (round 0, REVISE)

| # | Ruling | Evidence |
| - | ------ | -------- |
| R1 | The one-time device code may be shown in the renderer. Access tokens and refresh tokens may not | Review finding 1; Codex sign-in already shows its code |
| R2 | Keep the filtered installer log behind a disclosure. It is not a removal | Review finding 2; cli-setup-guide.component.ts:88-115 |
| R3 | After a clone or create, Git fetch and push must work for the private repository. Ptah asks before it changes the user's Git credential configuration. One gh resolver serves setup and the PR status reader | Review finding 3 |
| R4 | The direct Settings entry to Claude Accounts and the return to setup are named as new work | Review finding 4 |
| R5 | Secure storage is an implementation acceptance check for each OS, not a precondition for the design choice. Ptah detects and reports a plaintext fallback | Review finding 5 |
| R6 | The lane Install action appears in the shared matrix, so also in Settings | Same component; no reason to fork it |
| R7 | The Project step first shows only the current folder and the three choices. GitHub checks appear only after a GitHub choice. One Skip control for each step | Review note 7; the user wants a simpler flow |

Execution: the document-review agent type is not installed, so a general-purpose Claude opus agent did the review. Author family codex, reviewer family claude: cross-side.

## Gate 1: APPROVED (lane-review mode)

Requirements revision 1. Author codex, reviewer claude opus (cross-side), 1 revise round.
Carry-over notes for design and architecture:
- N14: the push check never writes to the remote. Read-only access or an empty repository is not a failure.
- N15: Home keeps both "Back to chat" and its Skip control.
- N16: a legacy record that landed on Home keeps that landing until new per-step progress is recorded.

Design executor: the host refused the antigravity fallback (only the user can pin a lane; the route selects
the design subagent). The `design` type is not installed, so its legacy alias `ui-ux-designer` runs, model sonnet.

## Release target: v2.1.5 (relayed by the Command Center session, not said in this session)

- PR 1985 and its blueprints PR merge first. Edits to onboarding.routes.ts, its spec and
  workspace-header.component.ts come last, after 1985 is on main. Read-only preview: feat/new-project-flow-core.
- Plan and review points: no repeated setup for users who completed it; a half-complete old setup continues
  correctly; clone, create and install need a clear user click, visible errors and a safe result without gh,
  without sign-in or offline; Windows and macOS paths.
- Never merge PR 1969. This session does not merge its own PR.
- Scope cuts are the user's decision. Until the user decides, the full scope stands.
- The user wants the prototype feedback before implementation: published as an artifact at revision 0,
  before the cross-side design review finished.

## Gate 1.7 rulings on design-spec-review.md (round 0, REVISE)

| # | Ruling |
| - | ------ |
| G1 | Findings 1-14 and notes 15-17 are accepted. The fixes go in design-spec.md. The prototype shows the main path and the high-risk states only; the spec text can cover the others |
| G2 | One guarded submit path for click and keyboard. Clone and Create need a valid target and a destination that the user chose. The current parent folder is only the starting location of the picker |
| G3 | Ptah asks before any Git configuration change, for a listed, a pasted and a created repository |
| G4 | Each exit during a running clone or create goes through one dialog: Stay, Keep running, Cancel. Keep running never switches the workspace by itself |
| G5 | Connect stays one column (note 15), subject to the user's feedback. Continue can stay hidden with a short reason |
| G6 | CLI tools: Continue and Skip stay reachable without a long scroll. Missing tools use the compact Add more strip. Order and concurrency stay visible |
| G7 | Strip words: one word set. Exactly one future step says "Next", and it is the first incomplete step after the current step; the others say "To do" |
| G8 | Implementation reuses the existing connection, guide and lane logic. The design changes presentation, not provider behavior |

Author claude sonnet, reviewer codex: cross-side.

## User decision on the prototype (revision 0)

User's words: "The onboarding is approved, but I want you to use icons and enhance the design a bit to adapt to
our glass UI with smaller text and white spaces and icons where possible."

- Approved: the flow, the step order and the one-column provider list as shown in the prototype.
- Requested: glass look, icons, smaller text, less white space. Sent to the design agent in revision round 1.
- Not answered: the two proposed cuts (organization owner on create, automatic update of an old gh). No cut is
  made without the user's decision, so both stay in scope.

## Gate 1.7: PASSED by the user's approval of the flow

The user approved the onboarding and asked for a visual refinement, which revision 1 delivers. The cross-side
re-review (round 1) returned REVISE with bounded items 2, 3, 8, 9, 10, 12, body copy and one tooltip. They do not
change the flow or the architecture boundaries. Round 2 fixes them while architecture runs. Implementation of a UI
batch starts only after the round 2 re-check.

| # | Ruling |
| - | ------ |
| H1 | Sentences that explain an action, a consent or a consequence use the body token (14/20). Labels, hints, states and metadata use 12/16. This keeps the user's compact direction |
| H2 | Detached work keeps its repository identity, destination and Git consent question until the user settles them |
| H3 | One manual view and one disclosure state for each provider |

## Design round 2 re-check: APPROVED

Author claude sonnet, reviewer codex (cross-side), 2 revise rounds. The UI batches may start after Gate 2.
Implementation notes: D:302-305 wins over the stale "Continue stays primary" entry at D:64; use the shared tooltip
above the step strip; the host keeps pending questions and detached results for each repository (H2).

## Release coordination and extra requirements (Command Center session, main at e3cd836b12)

Merge order: PR 1974, then PR 1985, then this task. The Command Center sends both merge commits.

| # | Requirement for the plan and the code |
| - | ------------------------------------- |
| C1 | Before 1974 merges: only new files and modules that no open PR changes. Files shared with 1974 wait for its commit on this branch. Files shared with 1985, app.config.ts and B16 wait for 1985 |
| C2 | New RPC types live in their own file. The export, the rpc.types.ts entry and the registry entries follow after 1974. Take the HOST_ONLY count from main at that time (other tasks change it too) |
| C3 | gh install: official HTTPS source, pinned version, SHA-256 before extraction, safe extraction (no traversal, no symlink), Ptah-owned folder, explicit user action, no administrator rights. Never replace a gh that the user installed. Ask before any update |
| C4 | No token in logs, RPC responses, renderer state, task files or screenshots. gh keeps the credential. Tell the user BEFORE a token can go to a plain file (stricter than the plan, which reports it after sign-in) |
| C5 | Argument arrays only; validate owner, name and URL; `--` before user values; never write into a folder that is not empty; clean up only what this run created |
| C6 | All github: methods are HOST_ONLY, with a test that fails if one becomes reachable from a remote client |
| C7 | Each step can be skipped. The app works fully without GitHub |
| C8 | One extra security review of the complete final diff by a different vendor |
| C9 | Unproven items stay in unproven-items.md. Use CI on Windows and macOS runners for ZIP and paths if the current workflows allow it. Fallback for an unproven system: show the official install instructions |

## Final design: APPROVED by the user

User's words: "Design approved." (after "New onboarding: final design" was published). The UI must match
design-spec.md and prototype/ at design revision 2. A later visual change needs the user's agreement.

## Gate 2 rulings, round 1 (plan review by Codex: REVISE, 15 findings)

All 15 findings are accepted. No user-reserved question is open. C1-C9 stay binding. Rulings that settle a choice:

| # | Ruling |
| - | ------ |
| A1 (F1) | No automatic parent sweep and no age-based deletion. Cleanup uses only the in-memory run identity, checked again before deletion. After a restart, Ptah deletes nothing and shows the path of the leftover folder |
| A2 (F2) | Publish without replacement. If the system cannot do that safely, keep the staging folder, stop, and show its path |
| A3 (F3, F4) | github.com is forced on each gh call. A create with an unknown result stays blocked. A repository with the same name is only a candidate that the user must review. POST is never repeated automatically |
| A4 (F5) | Grants, questions, results and pushes belong to one local window. A reload of the same window attaches again. Other windows and remote clients get a refusal |
| A5 (F6) | One running operation plus retained records per owner and checkout. No database |
| A6 (F7) | One activation generation covers picker, registration and host commit. Host files join the write set |
| A7 (F9) | Fixed HTTPS hosts and a small redirect limit. A failed update keeps the old executable. Quarantine attributes are never removed |
| A8 (F10) | HTTPS-only clone. No implicit fork-parent fetch. Git helper change only after consent for the same login and checkout |
| A9 (F14) | Each batch passes its own checks. B1 has types and an inert port only. Live names, maps, policy, counts, manifest and handlers land in one batch after PR 1974. B5 and B14 are split |
| A10 (F15) | Remove the 180/1024 path limits and the page-100 limit |
| A11 | Sign-in spike runs early in B3 and needs an authorized test account from the user. Until then the parser is built from v2.108.0 source fixtures and the result is listed as unproven |
| A12 | Keep it simple: no resolver TTL, no timestamp heuristic, no new Nx library, no PTY, no operation database |

Coordination note (Command Center, relayed user direction): no approval stop for agreed work. This matches `Approval: lane-review`.
Batches that PR 1974 and PR 1985 do not block start when the re-review has no open Blocking or Serious finding; smaller findings
are fixed inside the batches. Ask the user only for a visible design change, a scope change, or a critical or irreversible action.

## Gate 2 rulings, round 2 (re-review by Codex: REVISE, 1-8 open, plus batch-level fixes)

All 8 findings are accepted. F6, F9, F11, F12, F13 and F15 are resolved. Preferred mechanism for each; the architect must prove it or name a simpler safe one:

| # | Ruling |
| - | ------ |
| B1 (1) | Clone into a new private folder (random name, mode 0700) in the chosen parent, then publish with one rename when the final path is absent. A rename of a directory must never replace a file or a non-empty folder. On refusal keep the private folder, stop, and show its path. Cleanup touches only the private folder, after a confirmed stop and an identity check |
| B2 (2) | Bind the create to the owner, not to the active CLI account. Preferred: GraphQL `createRepository` with `ownerId` = the node ID of the confirmed owner, sent through `gh api graphql --hostname github.com`. Another active account must not be able to create for a personal owner ID. Verify against the public GitHub schema. For an organization, read the actor in the same request where possible and verify it. gh keeps the token. Add an account generation to owner reads, preview and submit |
| B3 (3) | The block key is owner/name, for all accounts. Keep actor, visibility and ID. A mismatch never gives credit. Ptah never decides that a create is absent and never repeats it. After a check that finds nothing, the user can press Create again: GitHub keeps names unique, so a second request cannot make a duplicate, and "name exists" leads to the candidate review |
| B4 (4) | Ownership never moves to another window. When the window is destroyed: grants, codes and questions end, a running operation can finish, and its result is not visible to the new window. The new window sees only "busy" while it runs. The checkout stays on disk and the user can open it with the picker. The owner/name block stays active in the host |
| B5 (5) | Preparation is separate from a synchronous activation in the workspace context manager. The host checks generation and operation ID at commit. After a timeout, the leave guard waits for a final status or a confirmed invalidation |
| B6 (6) | Only the full stop confirmation leaves `stop-failed`. Without it, the block and the folder stay |
| B7 (7) | Resolve the effective address offline with the exact clone configuration. Refuse a mismatch before contact. A generic or foreign helper that applies to GitHub and does not give access leads to manual setup and Check again. Ptah does not reset it (T81, approved text "other helpers are kept") |
| B8 (8) | B5c and its dependents wait for PR 1974 and PR 1985. B15 is additive. Cutover and deletions move to B16 together with the guard |
| B9 | All Moderate and Minor items of the re-review go into the owner batches. B8a comes before B9 |

### B10: coordinator corrections to plan revision 2

Revision 2 made two rules too strict. Both would stop the main function. The coordinator changed the plan text:

- **Publication.** The plan needed an experimental native call that Electron does not give, so no clone could reach the chosen folder.
  Now: `mkdir` reserves the final path, then `rename` replaces only that reservation. Tested on Linux in a temporary folder: a foreign
  empty folder, file or link stays untouched, and a file added after the reservation stops the rename. Windows and macOS: CI proof.
- **Personal create.** The plan blocked each personal create until a live account test. Now it is allowed: identity read directly
  before the write, mandatory owner ID, and a check of owner and `isViewer` in the response. The residual risk is an account change
  in a terminal in the same second. A mismatch gives no credit and no clone.
- **Cleanup.** The incomplete private folder of the run is removed with its content after a confirmed stop and an identity check.
  Otherwise each cancelled clone leaves a large hidden folder. It holds only the scratch data of the run.

## Gate 2 PASSED (architecture, revision 2 + B10 + round 3 corrections)

Authors: Claude lane (revisions 0-1), Codex lane (revision 2), coordinator (B10). Reviewer of the last round: Claude opus subagent
(card `arch-review2`; the `document-review` type is not installed, so `general-purpose`). It is cross-side to the Codex revision, not to the
Claude parts; Codex reviewed those in rounds 0 and 1. Verdict APPROVED, 0 Blocking, 0 Serious. M1-M5, N1-N4 and the leftovers are in the plan.
Waves 1-4 start now. Routing for wave 1: Codex gpt-6.2-astra for all five batches (ranking, high confidence).

C10 (Command Center, 16:10 UTC): PR 1985 merges before PR 1974, and PR 1974 needs hours. Files shared only with 1985 become free first.
Files shared with 1974: small additive edits are allowed after the 1985 merge when waiting would block for a long time; then send the PR 1974
session the files and lines. This replaces the merge order in C1. Batches B5b, B11, B6c and B5c can therefore start after the 1985 merge.
Accepted limit (B9): the existing cancel request names the provider, not the run. The button checks its run first. No RPC change.

B10 ruling (winget): the renderer cannot know before the press whether winget exists, and one new RPC for one edge case is not worth it.
Windows Copilot shows Install by platform, as the present wizard does. When the host answers `no-installer`, the row shows the existing
text "Ptah cannot install ... on this system", hides Install for this app run and offers Guide only. The design state "Guide only" is
therefore reached after one press. Existing helpers and texts only; the write set of B10 stays.

## Rulings for waves 3 to 5 (coordinator)

| # | Ruling | Evidence |
| - | ------ | -------- |
| W1 | The resolver accepts native executables only. A `gh` that is a script (Nix wrapper, asdf shim) is not used for setup; Ptah then offers its own copy. This is accepted | gh-paths.ts `executableGuard`; section 4.2 |
| W2 | The PR status reader must not lose such users. When `resolveForPr()` returns null, B5b keeps the reader behavior of today (plain `gh` from PATH) and does not report "unavailable". B5b adds a test for it | gh-executable-resolver.ts `resolveForPr`; the reader works with script wrappers today |
| W3 | Routing: route 3fa9ce79 (codex for B10, B13, B2b, B3, B4, B5a; Claude opus subagent for the review of waves 1-4). Fallback antigravity if codex reaches its limit | ptah_route_decide, 16:10 UTC |
| W4 | B13 blocker accepted: the stop state of an installer run was local to one button. The coordinator moved it to the root store `CliInstallStopStore` in cli-setup-action.component.ts, keyed by run ID. No change in core and no RPC change. The phase review must include this coordinator edit | Test "shares an unconfirmed stop with other views and a later view of the run"; 96/96 in 3 suites |
| W5 | Archive members: Windows ZIP has `bin/gh.exe` (2 members, no versioned folder). macOS and Linux have `gh_2.108.0_<os>_<arch>/bin/gh` (245 members) | artifact-record.md |
| W6 | B3 blocker accepted: `createRepository(input, beforeDispatch: AbortSignal)` and the outcome `not-dispatched` (cancelled, stale, spawn-failed). The signal counts only until the launch. After it, the API deadline and the classification apply. B4 passes the signal of the operation and treats `not-dispatched` as no write: no block, no uncertainty | §4.7 "Cancel before dispatch writes nothing"; B3 report |

Notes for the review of waves 1-4 (coordinator, not a defect yet):
- lanes-add-more-strip.component.ts replaces `CliSetupService` with a hand-written proxy (`laneSetupService`), only to see the `no-installer`
  reply. `useFactory` does not check its type, so a new method on the service can be absent without a compile error. Judge a simpler form: record the
  refusal in the shared root store next to the stop state (W4), which also makes Connect and the lanes agree.

Command Center message (peer, received after the handoff): confirms C1-C10 and adds these points as relayed user rules, not said by the user in this session:
- "Review failed before completion" on the PR is acceptable only with a complete local report for the exact final head and no open Critical or Major.
- Findings outside this diff that are on main with their own release-blocking task may stay open. Poll GitHub at most every 10 minutes.
- An unproven system at the end shows the official install instructions (same as C9).

B2b accepted by the coordinator review (source read completely). Points for B5b and the review of waves 1-4:
- Windows: `checked()` in gh-installer.ts compares `lstat` with `fstat` identity (dev and ino). Linux proves nothing about Windows here. The CI proof
  spec of B5b must run the real installer file steps (create, replace, recover) in a temporary folder on Windows and macOS, not only Git.
- `fingerprint()` reads and hashes the executable (tens of MB) synchronously in the main process, several times for each install. Judge the pause.
- `ghRequest` uses node:https. B5b must supply the Electron `net.request` port (section 9), so that the system proxy applies.
Routing: B4 runs on antigravity (gemini). The host ignored the codex choice, because Codex is near its weekly limit (90 %). Author families are now codex,
gemini and claude (coordinator edits W4, W6). The final reviewer families must take that into account.

B13 accepted. Its remaining gap (chip and step strip said "Installing" after a lost cancel reply) is fixed by the coordinator: `CliInstallStopStore` is
exported from settings-embed.ts; the chip and `liveState` use it. ready/ suites 227/227, NGC and eslint exit 0. Words are those of design-spec.md:153,190-191.
The review of waves 1-4 runs in two parts: renderer now (B8a, B9, B10, B12a, B13), host after B5a (B1, B2a, B2b, B3, B4, B5a, B6a, B6b, B7).
Renderer reviewer: Claude opus. Author family codex. The coordinator edits (W4 and this one) are claude: weaker evidence, the final review covers them.

B3: coordinator review done (github-api, github-sign-in, git-access read; github-readiness not read). 72/72 lane tests, project tsc clean. Coordinator checks wait for B4.
`declined` is final: design-spec.md:295,304-305 and plan:384. The page then shows the manual command and Check again. GitAccess does this correctly.

Renderer review (Claude opus, code-logic-review-renderer.md): REVISE, 0 Blocking, 7 Serious, 3 Moderate, 5 Minor. All findings accepted. S1-S7, M1, M2 and N1-N4 go
to fix batch FR1 (briefs/FR1.md has the rulings). M3 is in provider-setup-wizard.component.ts, a file of PR 1974: it moves to B11 under C10. N5 stays in B16.

B4 delivered by antigravity. Coordinator checks for B2b, B3 and B4: related tests, lint and typecheck exit 0. Coordinator edit: GhProcess keeps
`GIT_CEILING_DIRECTORIES` for Git children (plan 4.7 step 4), with a test. The coordinator read clone-workspace.ts to line 905, not repository-operation-runner.ts.
Known defects in clone-workspace.ts for the host fix round (HK1, HK2):
- HK1: when a `failed` clone cannot remove its private folder, the result has no `retainedPath`, so the user does not see the leftover folder (A1, A2).
- HK2: `collectBounded` keeps the first 64 KB. `clone --progress` can fill it, and the last lines ("no space left on device") are lost. Keep the tail of stderr.
The host review (B1, B2a, B2b, B3, B4, B6a, B6b, B7) starts now, not after B5a. B5a gets its review with the host fix round.

Host review (Claude opus, code-logic-review-host.md): REVISE, 0 Blocking, 6 Serious, 9 Moderate, 6 Minor. All accepted. Rulings:

| # | Ruling |
| - | ------ |
| X1 (S5) | Changes "partial backups stay untouched". A backup that this run made is removed by identity when the copy fails, then the marker. In recovery, when the live hash equals `marker.prior`, a backup that does not match is renamed to `gh-rejected-<uuid>` and recovery continues. All other uncertain states still block |
| X2 (S4) | Make and check the stage before the create request. On a volume that ignores `chmod`, the stage is accepted when owner, identity and direct parent are correct: the final checkout there has the same open modes, so the mode adds no protection. On each other volume mode 0700 stays mandatory. The security review must judge this |
| X3 (M9) | A stop is also confirmed when the child closed by itself after a failed kill: POSIX needs `close` and an absent process group, Windows needs an observed `close`. That is the evidence that a natural end already needs |
| X4 (M7) | The host retries the stop itself when the window is destroyed and before a new start. The result stays invisible to other windows (B4) |
| X5 (S1, M2) | `GhApiResult` and `GhCreateOutcome` carry the unconfirmed stop and the API failure. The architect rule "stop-failed keeps the slot" applies to `gh` calls too |
| X6 | Batches: HF1 = S5, S6, M5, minor 5. HF2 = S1-S4, M1-M4, M6-M9, minors 1-4 and 6, HK1, HK2, and the facade of B5a. HF2 starts after B5a |
B5b, CI proof on Windows: also run one guarded launch (gh-paths.ts takes the file ID with `fstat`, the launch guard compares with `statSync` of the path). If `dev`
differs between the two calls in Electron's Node, each launch is refused.

FR1 delivered by antigravity: related tests, lint and typecheck of core, chat and onboarding, and the renderer templates exit 0. `CliInstallStopStore` is now
`CliInstallStateStore` (stop state, kill-failed check, no-installer refusal). S5 reason text: "You can manage <name> in Providers." (present text of the page).
A second review by Claude opus covers the fixes; fix author family is gemini.

HF1 accepted by the coordinator (source read; X1 is implemented as ruled). Renderer review round 2 (code-logic-review-renderer-round2.md): 11 of 13 findings fixed,
S3 and S7 partly. Open: R1 Serious, R2 and R3 Moderate, R4-R7 Minor. All go to batch FR2, the last fix round of the renderer (cap: 2). Defects that are open after
FR2 go to the user before a push.

Command Center moved: reports go to session <peer session> (it sends the PR 1985 merge commit). Rules unchanged.

Command Center: PR 1992 is on main. After the commits of the current batches, and while no lane edits files, merge origin/main with a merge commit. New specs must pass
the `typecheck-spec` target. Checks: 2 verify slots by default.

FR2: R1-R7 confirmed fixed (review round 3). T1 and T2 (Moderate, new in FR2) corrected by the coordinator as the one bounded correction after the cap. Each new test
fails without its fix. chat: 182/182 in 6 suites, matrix 43/43 after the last test change, ngc and eslint 0 errors. The reviewer checks the correction.
Noticed, not in this diff: Cancel of the Codex in-app sign-in by keyboard leaves focus on `body`. Add it to B16 (visual and keyboard pass).

Renderer review APPROVED (round 4, 0 open; Claude opus; authors codex, gemini, and claude for the last correction: weaker evidence for that part, the final review covers it).

HF2 delivered by antigravity: 224/224 in 16 suites. Coordinator checks of cli-agent-runtime: related tests, lint, typecheck and typecheck-spec exit 0.
Waves 2 to 4 with the fix rounds are committed in separate commits. The second host review (HF1, HF2, B5a) runs on the commits; fixes follow in new commits.

B6c starts now. The complete file lists of PR 1974 and PR 1985 (17:33 UTC) and the other open pull requests do not contain its files, so C1 permits it. Before the
push, compare the lists again. B5b and B11 have files of PR 1974 and wait for the merge of PR 1985 (C10). main is merged (914f090d39); after it related tests,
typecheck and typecheck-spec pass for cli-agent-runtime, vscode-core, rpc-handlers and ptah-electron.

Second host review (code-logic-review-host-round2.md, Claude opus): REVISE, open 0 Blocking, 2 Serious, 5 Moderate, 8 Minor (M2 and minor 2 of round 1 partly fixed;
N1-N13 new, mostly in the facade). X2 (open modes on a volume that ignores chmod) is accepted by the reviewer. Triage and fix batch HF3: next coordinator session.

Second host review (Claude opus, code-logic-review-host-round2.md): REVISE, 0 Blocking, 2 Serious, 5 Moderate, 8 Minor open. X2 accepted. Rulings:

| # | Ruling |
| - | ------ |
| Y1 | N1-N12, M2 rest and minor 2 rest are accepted with the fix that the review proposes. Two lanes with separate files: HF3a = N6, N8, N12. HF3b = N1-N5, N7, N9-N11, M2, minor 2 |
| Y2 (N1, N3) | One host rule: before each GitHub read and each start, the facade first retries every unconfirmed stop, whoever owned it. While one stays unconfirmed, `busy` is true and the call returns the existing busy or check-failed answer. The owner of the stop is never shown to another window (B4) |
| Y3 (N2, N4) | One open question takes one answer, in the turn that receives it. "Not now" needs the owner window and the open question only. A stored "Not now" always wins over a late result of Allow or of a check |
| Y4 (N6) | The recovery after a confirmed Retry stop runs inside `GhInstaller.retryStop()`, before it returns, so the facade contract does not change. An unconfirmed stop in this recovery returns `false`. An uncertain file state still blocks (X1) |
| Y5 (N10) | The folder identity travels with each `retainedPath`. A path without a proved identity stays visible as text; `showFolder` still refuses it |
| Y6 (N13) | No code change. design-spec.md:224-225 shows only a moving bar during an install and uses the stage only after a failure; `mapInstallOutcome` sets that stage from the error. The design has no "verifying" sign-in state. HF3b adds a short comment at the local type: the stage has a meaning only for `failed`. B14a must not show the stage of a running install |
| Y7 (N9) | B5b also sets a limit for the wait on `terminateAll()` at quit |

Routing: route 8a847170 (HF3a and HF3b antigravity by ranking, re-review by a Claude opus subagent). This is fix round 2 of 2.

Privacy scan before the first push (asked by the Command Center, read only): the real home path of the machine is in 3 task files of commit 32fdb38f5b
(design-spec-review.md, implementation-plan-review.md, briefs/common.md). No token, computer name or personal email in contents or messages. No push before the user
decides about the local history. Rule from now on: task files use `<worktree>`, `<main checkout>` and `<home>`; the spawn task of a lane carries the real path.

Privacy, relayed by the Command Center (peer; the user has not confirmed it in this session): the user approved a clean branch. Plan: continue here; at the end make a new
branch from the then current origin/main with the same content in a few logical commits; keep the old branch local, never push or delete it. Proof before the push: equal trees except
the cleaned task files, 0 private values in each new commit, check-home-paths passes. Nothing is pushed before the user confirms this directly in this session.

Coordinator review of HF3a and B6c (source read; before the independent review):

| # | Ruling |
| - | ------ |
| Z1 (HF3a) | N8 and N12 accepted. N6 returned: the wait for the exclusive lease in `retryStop()` had no limit, and a second fenced `gh` child holds a reader pin, so all GitHub calls could wait without end. Concurrent callers must share one attempt |
| Z2 (B6c) | The main-window check fails closed: no bound `WORKSPACE_ACTIVATION_WINDOW_HOST` means REMOTE_FORBIDDEN for each request with `activation`. B5b binds the host (`mainWindowId`, `onWindowDestroyed`) in Electron and tests it |
| Z3 (B6c) | The activation store avoids `Map.set` because `permission-write-sites.spec.ts` lists each such call. PR 1974 and PR 1985 edit that spec, so B5c changes the store to a Map and adds the reviewed row after both merges |

An orphaned Jest run of HF2 held a verify slot for 36 minutes: its wrapper was dead, and Jest used no CPU. The coordinator stopped it (worktree, command and process group checked).
Open question for the review: does a github-cli spec leave an open handle that stops Jest from ending? Compare with the end of the HF3a and HF3b runs.

B6c review (Claude opus, code-logic-review-b6c.md): REVISE, 0 Blocking, 2 Serious, 5 Moderate, 6 Minor. Rulings:

| # | Ruling |
| - | ------ |
| AA1 | S1, S2, M1, M2, M3, M5 and minors 1, 2, 3, 4 and 6 are accepted. Fix batch B6c-F. `workspace-aware-state-storage.ts` joins the write set for M2 |
| AA2 (S1) | "Active path" for the renderer is the storage value, or the lifecycle value when storage has none. The coordinator checks this value; the manager checks only that its own storage value did not change |
| AA3 (M4) | No host change: `main` has the same race between ordinary switches, and their behavior stays. B8b must wait for its own pending ordinary switches before `begin`, and test it. A remote switch that started before `begin` can still win: accepted limit, the push shows the real folder |
| AA4 (minor 1) | `begin` is refused when all 64 records are pending or in flight. Eviction of unread terminal answers stays: B8b treats an unknown key as "read the real state", not as proof |
| AA5 (minor 5) | No change. No listener registers or removes a folder inside a commit |

Host round 3 review (Claude opus, code-logic-review-host-round3.md): no Blocking or Serious finding. The fix rounds are used up, so the coordinator made one bounded correction. Rulings:

| # | Ruling |
| - | ------ |
| AB1 (H1, H2) | Accepted. `GhProcess` reports each fence change to the facade, and the facade pushes when the reported busy value changes. A child that ends after a failed stop lifts its own fence, without a second signal |
| AB2 (H3) | Accepted. A probe that the host refused to start does not reject the new copy: marker and block stay until the next recovery |
| AB3 (H4) | Accepted. "Not now" to an open question does not wait for a check, and the refusal is recorded in the same turn |
| AB4 (H5) | Accepted. For a `gh…` name the filter removes a closed quoted value, one word after `=`, and in each other case the rest of the line |
| AB5 (H6) | Partly done: tests for H1 to H5 are new. A test for the ownerless `stop-failed` install is optional and goes to B5c |
| AB6 | Reviewer of the correction: a Gemini lane was requested, but the host router ignored the pin (`pin-not-user-named`) and started a Claude lane. Same family as the author, thus weaker evidence. The final review of the full diff and the security review (C8) must include the correction and come from another family. Defects that stay open go to the user |

B6c-F second review (Claude opus, code-logic-review-b6c-round2.md): APPROVED, 2 Minor. Rulings:

| # | Ruling |
| - | ------ |
| AC1 (N1) | Accepted, corrected by the coordinator. A rollback with no earlier active storage only clears the active path. `release()` alone decides about the removal. The new test fails without the fix |
| AC2 (N2) | Accepted. New test: a listener throws after the activation and in each undo step. It fails when the undo steps are not separate |
| AC3 | B8b: the `activePath` of a settled key is the path at the time of the failure. Do not show it as the present folder: read the real state (see AA4) |

Review of the host correction (Claude opus, same family as the author, code-logic-review-host-correction.md): APPROVED, 5 Minor. The fix rounds are used up. Rulings:

| # | Ruling |
| - | ------ |
| AD1 (K4) | Corrected: two comments only |
| AD2 (K1) | Open, goes to B5c. After "Not now", an offline check can show `inconclusive`. The refusal is kept and the question does not open again |
| AD3 (K2) | Open, goes to B5c. The log filter must also remove `GH_AUTH=Basic x`, `GH_PAT=ab"c x"`, `GH_PAT=abc\ x`, `GH_PAT => x` and `_GH_PAT=x` |
| AD4 (K3) | Open, goes to B5c. A quit that stops the last running probe must not reject the new copy |
| AD5 (K5) | Open, goes to B5c, together with the test of AB5 |

Start of work that PR 1985 does not block (Command Center message, 20:00 UTC; file lists of all open pull requests compared):

| # | Ruling |
| - | ------ |
| AE1 | B14a starts now as B14a-1 and B14a-2. It needs the GitHub types only. `rpc-workspace.types.ts` is exported and no open pull request changes it, so it exports the type file until B5c. No RPC name is added (C2 stays for names) |
| AE2 | B8b is split. B8b-1 (activation in the layout service) starts now. `GithubSetupService` waits for B5c |
| AE3 | The Minor host findings of AD2 to AD5 become batch HF4 and do not wait for B5c |
| AE4 | B15: the CLI tools component and the link guard can start before B14b. The change of `onboarding-home.component.ts` overlaps with open PR 1969: do it later, together with B16 |
| AE5 | B5b, B11, B5c wait for the merge of PR 1985. B5b and B11 have no file of PR 1985, but they have files of PR 1974, which stay closed until then (C10). B12b and B14b wait for B5c |

| # | Ruling |
| - | ------ |
| AF1 | The Command Center proposed to start B5b and B11 before the merge of PR 1985, with small additive edits in files of PR 1974. The user's task message permits these edits only after that merge, and a peer message does not change a user rule. The user decides |
| AF2 | B5b is split. B5b-1 has only files that PR 1974 and PR 1985 do not change. B5b-2 is the wiring in the four closed files (cli-agent-runtime index.ts and di/tokens.ts, bootstrap.ts, phase-4-handlers.ts) |
| AF3 | B11 stays closed: its main file is providers-settings.component.ts, a file of PR 1974 |

B8b-1 review (Claude subagent, code-logic-review-b8b-1.md): REVISE, 1 Blocking, 3 Moderate, 2 Minor. Rulings:

| # | Ruling |
| - | ------ |
| AG1 (D1) | Accepted. One commit can send two pushes, and the first had no origin. Host and renderer both change: each push of a commit or its rollback carries the commit origin, and the attempt ignores all of them |
| AG2 (D2 to D6) | Accepted. Fix batch B8b-1F, one round, then a short second review. B8b-1 is not committed before |

B14a review (Claude subagent, code-logic-review-b14a.md): REVISE, 1 Blocking, 6 Serious, 7 Moderate, 4 Minor. Rulings:

| # | Ruling |
| - | ------ |
| AH1 | B1, S1 to S5, M1 to M7 and m1 to m4 are accepted. Fix batches B14a-F1 (setup, operation, Git access, choice) and B14a-F2 (clone, create, destination) |
| AH2 (S6) | Host fix, after HF4: the runner keeps the repository address of an unproven namesake for "View on GitHub", and it is still no proof that the repository belongs to this operation. Batch HF5 |
| AH3 (texts) | Each approved text and control of design-spec.md and the prototype returns, with one exception: the Git question names github.com and gist.github.com "for this user" (plan 4.8), because the command changes both |
| AH4 (states without a design) | The lane texts stay for now, corrected where the review found a false claim. The coordinator shows the final list to the user before the pull request is ready |
| AH5 (visibility after a copy failure) | The snapshot has no visibility. The panel gets an optional input, and it shows no visibility when the value is not known |
| AH6 (interface) | Inputs `busy` and a refused-request message, focus methods, and separate actions for "open the copy" and "open that folder" are added now. `signInStorage` keeps the neutral text when the host does not know the storage |

Peer message (20:40 UTC, relayed, not typed by the user in this session): the user approved the clean branch and did not approve early edits in files of PR 1974.
AF1 is settled in the strict direction: B5b-2 and B11 wait for the merge of PR 1985. The clean branch still needs the user's own message here before the first push.

Executor limits (20:51 UTC): the Gemini lanes of B8b-1F and B14a-F1 stopped at their 5-hour limit without a file change (reset in about 23 minutes). Codex is at 98% weekly,
grok and kimi are at their limit. Subagent reason: no other lane has room, thus Claude subagents implement B8b-1F, B14a-F1 and B14a-F2. Reviewer of these fixes: a Gemini lane after the reset.

HF4 and HF5 review (Claude subagent, code-logic-review-hf4.md): REVISE, 2 Moderate, 2 Minor. Rulings:

| # | Ruling |
| - | ------ |
| AI1 (D1) | Accepted. In the recovery inside `install`, the verified staged copy replaces a live file that equals `marker.next` and gives no exit code. The boot recovery keeps marker and block, as now |
| AI2 (D2) | Accepted. A probe that the host stopped (quit or abort) proves nothing, whatever its exit code is. Reason: `taskkill /F` ends the child with code 1 on Windows |
| AI3 (D3) | Accepted. A check that proves another state removes the ID from `declinedOperations` |
| AI4 (D4) | Accepted. The log filter also accepts `+=` and `?=` as separators |
| AI5 | One fix batch, HF4-F, with a test for each point that fails without the fix. Then a short second review |

B15-1 review (Claude subagent, code-logic-review-b15-1.md): REVISE, 1 Serious, 2 Moderate, 5 Minor. Rulings:

| # | Ruling |
| - | ------ |
| AJ1 (S1) | Accepted. B11 owns the fix: a Codex value for `PendingSettingsTab.drawer` in core, and its mapping in Settings. The component payload and its test change in the same batch |
| AJ2 (M1) | Accepted for B16: the matrix link "Check Claude account" must keep the return record to setup |
| AJ3 (M2) | B11 and B16 return the focus to the control that opened Settings, as the accepted B11 contract says |
| AJ4 (m4, m5) | Fix now in a small batch B15-1F: role of the loading label, and tests that fail without the named behavior |
| AJ5 (m1, m2, m3) | m1 is not reachable today and m2 follows the plan: no change. m3: B16 checks the split in the Electron build of the visual check |

B5b-1 corrections by the coordinator: bracket access to environment keys, type-only exports for the native file tests, the active folder and not the first folder,
and plain `gh` in the pull request reader when the resolver finds no executable (W2). The old reader test for a null resolution expected the opposite and is removed.
The 8 lint errors "Static imports of lazy-loaded libraries" came from an old Nx project graph. After a graph refresh, lint has 0 errors.

## Execution of the fix batches and second reviews (coordinator, 21:13 UTC)

| # | Ruling |
| - | ------ |
| AK1 | HF4-F and B15-1F run as Claude subagents. The router proposed codex for B15-1F, but codex is at 98% of its weekly limit |
| AK2 | Reviews of B5b-1 (first), B8b-1 and B14a (second): the coordinator asked for the listed Ollama Cloud fallback. The host ignored that choice (`pin-not-user-named`) and started the routed antigravity lane with a Claude model. The reviewer family is the author family for the Claude parts, thus weaker evidence. The final review and the security review (C8) must come from another family |
| AK3 | B8b-1 second review: APPROVED (Claude model, weaker evidence). N1 (Minor: the list can stay on the base folder when a refused switch and the next read both fail) goes to B8b-2 |
| AK4 | B14a second review: APPROVED (Claude model, weaker evidence). n2 (a changed target after a create did not say that Ptah will not create it again) corrected by the coordinator with a test. n1 (the panel shows two manual commands, the prototype shows one) goes to B5c: the host sends only the command of its platform. B14b: `review-target` of `clone-created` opens the clone form, never the create form |
| AK5 | B5b-1 first review: REVISE (Claude model). D1 (Moderate) accepted: the request adapter pauses the response when the consumer is slow, and does not abort. D2 accepted: `resolveForPr` returns null only for `missing` and `failed`; a lock timeout or an exception reaches the reader, which answers `failed`. The coordinator makes both edits in github-setup-composition.ts + spec |
| AK6 | B5b-1 D3 (Minor) goes to B5c: each `github:` handler compares the calling window with `mainWindowId()` before it calls the facade. This check also starts the observation of the window. Test: a reload after the first `listRepositories` revokes its grants |
| AK7 | HF4-F, HF5 and B15-1F second review: APPROVED (Claude subagent, weaker evidence). R1 (a URL query without a name stayed after a secret word) and R2 (`authorization` with `+=` or `?=`) corrected by the coordinator in the log filter, with tests |
| AK8 | B5b-1 D1 and D2 corrected by the coordinator. Each test failed when its fix was removed. A short second review follows |
| AK9 | B5b-1 second review: REVISE. B1 (Blocking, reproduced in Electron 44.4.3) accepted: the request emits `close` before the response, so each download failed. The adapter now watches the response only, and the test double closes the request like Electron. M1 (`NAME+=Bearer value`) corrected in the log filter |
| AK10 | Proof of B1 by the coordinator: the adapter ran in the real Electron (Linux) against a local HTTP server. 32 MiB, the same with a slow reader, a late response and a 302 succeeded; a cut connection gave the download error. Not proven: TLS, a proxy, GitHub, Windows, macOS. The final full review covers this correction |

## Visual check of the live Connect and CLI install surface (coordinator, 21:55 UTC)

| # | Ruling |
| - | ------ |
| AL1 | visual-review-connect.md: REVISE. Items 1 to 4 and 6 to 15 are accepted. Fix batch VF1. They bring the surface back to the approved design, so they are no design change |
| AL2 | Item 5 (install progress bar in the light theme) waits for the merge of PR 1985, because `styles.css` is a file of that pull request. Owner: B16 |
| AL3 | The capture file `onboarding-connect-check.shot.ts` stays until the second check. B16 decides if it stays in the branch |
| AL4 | Incident: the default e2e fixture does not isolate HOME, and a trial run wrote to the real Ptah home of the user. Each later visual run uses a temporary HOME. The fixture is on main and is not changed here; the user decides about a separate task |
| AL5 | VF1 code review: REVISE (Claude subagent, weaker evidence). D1 (empty live regions left the accessibility tree), D2 (the failure text named a control in the closed Details) and D4 (the text named a button that Connect does not have) corrected by the coordinator, with tests. New texts: "Ptah could not start the install." and "choose Do it myself in Details". They go into the text list for the user (AH4) |
| AL6 | VF1 D3 (Minor: the log can show twice when a new start fails after a cancelled run) is accepted and stays |
| AL7 | Second visual check: APPROVED (Claude subagent, weaker evidence; images of the build before AL5). B16 owns the rest: item 5, `min-h-6` on the Details summary of a CLI card, side space for the heading ring, and new captures at 320 and 660 px and of `no-installer` |

## User decisions in the tab (2026-12-24)

| # | Ruling |
| - | ------ |
| AM1 | The user approved early integration: the remaining batches do not wait for PR 1985 or PR 1974. Edits in their files stay small and additive. This replaces C1, C10, AF1 and AL2 for this branch. The two pull requests stay untouched |
| AM2 | The user approved a design change: Home shows only the current folder name and a "Change" link to the Project step. Home has no folder switcher, Open folder, New folder or Review project control. This replaces the folder row of design-spec.md for Home |
| AM3 | No clean branch: the user approved a push of this branch as it is |
| AM4 | The user wants no further review and no test work for this pull request. The coordinator runs only the type and template checks and the build that the dev instance needs. The push hook and CI stay active. The final security review of C8 does not run; the pull request says so |
| AM5 | No separate task for the test that writes to the real settings folder |

### Trial result, 2026-12-24

| - | ------ |
| - | ------ |
| AN1 | The user asked for one main action in the footer: Clone and Create move from the form to the footer, at the place of Continue. The form names the button with the `form` attribute |
| AN2 | The user asked for a centered card: the setup card is in the middle of the free height. A card that is higher than the window starts at the top |
| AN3 | Coordinator decision that follows from AN1: the repository list has its own scroll area, so "Save in" stays near the footer |
| AN4 | Defect from the trial: a folder never opened after a clone, because the window sent the activation key with two extra fields and the strict host schema refused it. The window now sends only the two key fields |
| AN5 | The user asked the coordinator to test all flows with the GitHub account of the user and to open the pull request |
| AN6 | Defects from that test, corrected: the page that the shell builds again after a folder change now continues the Git access check (hand-over through `reviewOperationId`). The access check compared the web address with the clone address that ends in `.git`, so it was always inconclusive |

### Second trial result, 2026-12-24

| # | Ruling |
| - | ------ |
| AO1 | The user asked for more room: the setup card is up to 69rem wide on each step, and the three project choices are in one row when the card has the space |
| AO2 | The user asked for round buttons in the onboarding. The shell sets `--ptah-radius-control`, `--rounded-btn` and `--rounded-badge` to a pill radius for each theme |
| AO3 | The user asked for all actions near Skip and Back. The panels register their buttons in `StepActionsSlot`, and the step footer shows them. This replaces the part of AN1 that names only Clone and Create. Back in a form goes to the choices, so the "All choices" row is removed |
| AO4 | The user asked for a loading counter: the host reads the progress of `git clone`. The panel shows the phase, the percent, the received size and the time |
| AO5 | The user asked for GitHub marks and repository facts. The folder card and the Home line show the repository, the branch and the last commit. They come from a local Git read, with no GitHub request |
| AO6 | The Git access panel exists only while the operation panel shows it. Without this rule, its "Check again" button was in the footer during a clone |
| AO7 | CI corrections: the identity tests keep the old directory, because Linux can use its inode number again. The activation test waits for time and not for a count of event-loop turns. The capture scenarios use the texts of the new Connect step |

### Final review corrections, 2026-12-24

| # | Ruling |
| - | ------ |
| AP1 (M1) | Accepted. A failed "Allow" no longer looks like a finished answer. `setup-failed`: Git settings did not change, the question stays open and a second Allow works. `setup-incomplete`: the settings may have changed, but Git still gets no sign-in; the panel shows the manual command and Check again. The host logs the outcome without command output |
| AP2 (Minor 5) | Accepted. The page clears `reviewOperationId` only after the refresh, and only if it still lives, so the page that replaces it can continue the check |
| AP3 (part 2, Minor 1) | Follow-up, not in this pull request. X1 keeps all uncertain file states blocked, and a test protects a partial marker. A crash during the marker write, or a damaged private copy without a marker, still needs a manual repair. The audit comment now says so |
| AP4 | Follow-ups: refused dismiss (Minor 4), stale folder after a lost reply and three failed reads, Install buttons after four failed probes |
